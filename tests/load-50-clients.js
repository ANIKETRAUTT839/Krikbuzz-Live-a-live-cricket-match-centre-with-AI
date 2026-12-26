'use strict';

// Standalone 50-client realtime fan-out & reconnect replay benchmark.
// Usage: node tests/load-50-clients.js [baseUrl]
// If no baseUrl is given, spins up an ephemeral in-process Krikbuzz Live server.

const WebSocket = require('ws');
const { createApp } = require('../server/app');
const config = require('../server/config');

function openClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const balls = [];
    const timestamps = new Map();
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          balls.push(msg.seq);
          timestamps.set(msg.seq, Date.now());
        }
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, balls, timestamps }));
    ws.once('error', reject);
  });
}

async function waitFor(fn, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

async function main() {
  const externalUrl = process.argv[2];
  let ctx = null;
  let baseUrl = externalUrl;
  let wsBaseUrl = '';

  if (!externalUrl) {
    ctx = createApp({ dbPath: ':memory:', autoStart: false, seedBalls: 5 });
    const addr = await ctx.start(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  } else {
    wsBaseUrl = externalUrl.replace(/^http/, 'ws');
  }

  try {
    const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    }).then((r) => r.json());

    const N = 50;
    console.log(`Connecting ${N} concurrent WebSocket clients to ${wsBaseUrl}/ws?matchId=demo&since=0 ...`);
    const clients = await Promise.all(
      Array.from({ length: N }, () => openClient(`${wsBaseUrl}/ws?matchId=demo&since=0`))
    );

    const replayOk = await waitFor(() => clients.every((c) => c.balls.length >= 5), 5000);
    if (!replayOk) throw new Error('Timed out waiting for initial replay on 50 clients');

    const latestSeq = Math.max(...clients.flatMap((c) => c.balls));
    const targetSeq = latestSeq + 1;
    const t0 = Date.now();
    await fetch(`${baseUrl}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminRes.token}` },
      body: JSON.stringify({ batterRuns: 6 }),
    });

    const liveOk = await waitFor(() => clients.every((c) => c.balls.includes(targetSeq)), 1000);
    const totalMs = Date.now() - t0;
    const latencies = clients.map((c) => c.timestamps.get(targetSeq) - t0).filter((v) => Number.isFinite(v));
    latencies.sort((a, b) => a - b);

    const p50 = latencies[Math.floor(latencies.length * 0.5)];
    const p95 = latencies[Math.floor(latencies.length * 0.95)];
    const max = latencies[latencies.length - 1];

    console.log(`Result: ${liveOk ? 'PASS' : 'FAIL'} — ${N} clients received seq #${targetSeq}`);
    console.log(`Fan-out latencies: p50=${p50}ms, p95=${p95}ms, max=${max}ms, wall=${totalMs}ms (SLA: <1000ms)`);

    for (const c of clients) c.ws.close();
    if (!liveOk || max >= 1000) process.exitCode = 1;
  } finally {
    if (ctx) await ctx.stop();
  }
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
