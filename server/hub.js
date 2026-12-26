'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const config = require('./config');

class RealtimeHub {
  constructor(db, options = {}) {
    this.db = db;
    this.redisUrl = options.redisUrl !== undefined ? options.redisUrl : config.redisUrl;
    this.instanceId = options.instanceId || config.instanceId;
    this.wss = null;
    this.rooms = new Map(); // matchId -> Set<ws>
    this.pubClient = null;
    this.subClient = null;
    this.pubsubMode = 'local';
    this.heartbeatTimer = null;

    this.metrics = {
      ballsBroadcast: 0,
      messagesSent: 0,
      lastFanoutMs: 0,
      maxFanoutMs: 0,
      avgFanoutMs: 0,
      fanoutSamples: 0,
    };
  }

  async initRedis() {
    if (!this.redisUrl) {
      this.pubsubMode = 'local';
      return;
    }
    try {
      const { createClient } = require('redis');
      this.pubClient = createClient({ url: this.redisUrl });
      this.subClient = this.pubClient.duplicate();

      this.pubClient.on('error', (err) => {
        console.error('[Redis pub] error:', err.message);
      });
      this.subClient.on('error', (err) => {
        console.error('[Redis sub] error:', err.message);
      });

      await this.pubClient.connect();
      await this.subClient.connect();

      await this.subClient.pSubscribe('krikbuzz:match:*', (message, channel) => {
        try {
          const matchId = channel.slice('krikbuzz:match:'.length);
          const payload = JSON.parse(message);
          this._deliverLocal(matchId, payload);
        } catch (err) {
          console.error('[Redis sub] parse error:', err.message);
        }
      });

      this.pubsubMode = 'redis';
      console.log(`[Hub] Redis pub/sub enabled (${this.redisUrl}) on instance ${this.instanceId}`);
    } catch (err) {
      console.warn(`[Hub] Could not connect to Redis (${err.message}); falling back to local pub/sub.`);
      this.pubsubMode = 'local';
      this.pubClient = null;
      this.subClient = null;
    }
  }

  attach(server) {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws, req) => {
      try {
        this._handleConnection(ws, req);
      } catch (err) {
        console.error('[WS] connection error:', err.message);
        ws.close(1011, 'Internal error');
      }
    });

    // Heartbeat to prune dead sockets cleanly
    this.heartbeatTimer = setInterval(() => {
      if (!this.wss) return;
      for (const ws of this.wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        ws.ping();
      }
    }, 30000);
    this.heartbeatTimer.unref?.();

    return this.wss;
  }

  _handleConnection(ws, req) {
    const baseUrl = `http://${req.headers.host || 'localhost'}`;
    const url = new URL(req.url || '/ws', baseUrl);
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const hasSince = sinceParam !== null && sinceParam !== '';
    const sinceSeq = hasSince ? Math.max(0, Number.isFinite(Number(sinceParam)) ? Math.floor(Number(sinceParam)) : 0) : null;

    const match = this.db.getMatch(matchId);
    if (!match) {
      ws.send(JSON.stringify({ type: 'error', error: `Match '${matchId}' not found` }));
      ws.close(1008, 'Match not found');
      return;
    }

    ws.isAlive = true;
    ws.matchId = matchId;
    ws.lastSentSeq = sinceSeq !== null ? sinceSeq : -1;
    ws.replaying = true;
    ws.pendingLive = [];

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    // Register socket FIRST before reading DB so any concurrent live broadcast
    // gets buffered in ws.pendingLive instead of dropped!
    if (!this.rooms.has(matchId)) {
      this.rooms.set(matchId, new Set());
    }
    this.rooms.get(matchId).add(ws);

    ws.on('close', () => {
      const room = this.rooms.get(matchId);
      if (room) {
        room.delete(ws);
        if (room.size === 0) this.rooms.delete(matchId);
      }
      this._broadcastPresence(matchId);
    });

    ws.on('error', () => {
      // handled by close
    });

    // Send hello frame
    this._safeSend(
      ws,
      JSON.stringify({
        type: 'hello',
        matchId,
        lastSeq: match.last_seq,
        replayFrom: sinceSeq,
        instanceId: this.instanceId,
        pubsubMode: this.pubsubMode,
        viewers: this.getViewerCount(matchId),
      })
    );

    // Ordered replay-before-live: send every missed ball (seq > sinceSeq) strictly in ascending seq order
    if (sinceSeq !== null) {
      const missedBalls = this.db.getBallsSince(matchId, sinceSeq);
      for (const ball of missedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (ball.seq > ws.lastSentSeq) {
          this._safeSend(ws, JSON.stringify({ type: 'ball', ...ball, replayed: true }));
          ws.lastSentSeq = ball.seq;
        }
      }
    }

    // Flush any live events buffered during replay, strictly ordered & deduplicated by seq
    ws.replaying = false;
    const buffered = ws.pendingLive;
    ws.pendingLive = [];
    buffered.sort((a, b) => (a.seq || 0) - (b.seq || 0));
    for (const evt of buffered) {
      if (evt.type === 'ball') {
        if (typeof evt.seq === 'number' && evt.seq > ws.lastSentSeq) {
          this._safeSend(ws, JSON.stringify(evt));
          ws.lastSentSeq = evt.seq;
        }
      } else {
        this._safeSend(ws, JSON.stringify(evt));
      }
    }

    this._broadcastPresence(matchId);
  }

  _safeSend(ws, serialized) {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(serialized);
      this.metrics.messagesSent += 1;
      return true;
    } catch {
      return false;
    }
  }

  _deliverLocal(matchId, payload) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const startNs = process.hrtime.bigint();
    const serialized = JSON.stringify(payload);
    let sentCount = 0;

    for (const ws of room) {
      if (ws.readyState !== WebSocket.OPEN) continue;

      if (ws.replaying) {
        ws.pendingLive.push(payload);
        continue;
      }

      if (payload.type === 'ball' && typeof payload.seq === 'number') {
        if (payload.seq <= ws.lastSentSeq) continue;
        if (this._safeSend(ws, serialized)) {
          ws.lastSentSeq = payload.seq;
          sentCount += 1;
        }
      } else {
        if (this._safeSend(ws, serialized)) sentCount += 1;
      }
    }

    if (payload.type === 'ball' && sentCount > 0) {
      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      this.metrics.ballsBroadcast += 1;
      this.metrics.lastFanoutMs = Number(elapsedMs.toFixed(3));
      this.metrics.maxFanoutMs = Number(Math.max(this.metrics.maxFanoutMs, elapsedMs).toFixed(3));
      this.metrics.fanoutSamples += 1;
      this.metrics.avgFanoutMs = Number(
        ((this.metrics.avgFanoutMs * (this.metrics.fanoutSamples - 1) + elapsedMs) / this.metrics.fanoutSamples).toFixed(3)
      );
    }
  }

  publish(matchId, payload) {
    if (this.pubsubMode === 'redis' && this.pubClient) {
      this.pubClient
        .publish(`krikbuzz:match:${matchId}`, JSON.stringify(payload))
        .catch((err) => {
          console.error('[Redis pub] publish failed, delivering locally:', err.message);
          this._deliverLocal(matchId, payload);
        });
      return;
    }
    this._deliverLocal(matchId, payload);
  }

  _broadcastPresence(matchId) {
    const viewers = this.getViewerCount(matchId);
    this._deliverLocal(matchId, { type: 'presence', matchId, viewers });
  }

  getViewerCount(matchId) {
    const room = this.rooms.get(matchId);
    if (!room) return 0;
    let count = 0;
    for (const ws of room) {
      if (ws.readyState === WebSocket.OPEN) count += 1;
    }
    return count;
  }

  getTotalViewers() {
    let total = 0;
    for (const room of this.rooms.values()) {
      for (const ws of room) {
        if (ws.readyState === WebSocket.OPEN) total += 1;
      }
    }
    return total;
  }

  getMetrics(matchId = null) {
    return {
      instanceId: this.instanceId,
      pubsubMode: this.pubsubMode,
      connectedClients: matchId ? this.getViewerCount(matchId) : this.getTotalViewers(),
      totalConnectedClients: this.getTotalViewers(),
      ...this.metrics,
    };
  }

  async close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.wss) {
      for (const ws of this.wss.clients) {
        ws.terminate();
      }
      await new Promise((resolve) => this.wss.close(resolve));
      this.wss = null;
    }
    if (this.subClient) {
      await this.subClient.quit().catch(() => {});
      this.subClient = null;
    }
    if (this.pubClient) {
      await this.pubClient.quit().catch(() => {});
      this.pubClient = null;
    }
  }
}

module.exports = { RealtimeHub };
