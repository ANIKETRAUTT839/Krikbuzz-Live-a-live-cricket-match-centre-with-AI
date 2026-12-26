'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const config = require('./config');
const { createDatabase } = require('./db');
const { createAuthMiddleware, verifyPassword, signToken, sanitizeUser } = require('./auth');
const { RealtimeHub } = require('./hub');
const { MatchSimulator } = require('./simulator');
const { SlidingWindowRateLimiter } = require('./rateLimiter');
const { BUCKETS } = require('./scoreboard');
const { moderateChatMessage, answerMatchQuestion } = require('./ai');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createApp(options = {}) {
  const dbPath = options.dbPath !== undefined ? options.dbPath : config.dbPath;
  const autoStart = options.autoStart !== undefined ? options.autoStart : config.autoStartSimulator;
  const seedBalls = options.seedBalls !== undefined ? options.seedBalls : 8;
  const ballIntervalMs = options.ballIntervalMs !== undefined ? options.ballIntervalMs : config.demoBallIntervalMs;
  const redisUrl = options.redisUrl !== undefined ? options.redisUrl : config.redisUrl;

  const db = createDatabase(dbPath);
  const hub = new RealtimeHub(db, { redisUrl, instanceId: options.instanceId || config.instanceId });
  const simulator = new MatchSimulator(db, hub);
  const chatLimiter = new SlidingWindowRateLimiter(config.chatRateLimitMax, config.chatRateLimitWindowMs);
  const { requireAuth, optionalAuth, requireAdmin } = createAuthMiddleware(db);

  // Prune rate limiter periodically
  const pruneTimer = setInterval(() => chatLimiter.prune(), 60000);
  pruneTimer.unref?.();

  // Seed initial deliveries for demo match so scoreboard & Q&A are immediately rich
  if (seedBalls > 0) {
    simulator.seedInitialBallsIfEmpty('demo', seedBalls);
    simulator.seedInitialBallsIfEmpty('ipl-demo', Math.min(seedBalls, 4));
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  // Basic CORS for dev server / cross-origin test clients
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('X-Instance-Id', hub.instanceId);
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Handle malformed JSON cleanly
  app.use((err, _req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    next(err);
  });

  function formatMatchSummary(matchRow) {
    const sb = simulator.getScoreboard(matchRow.id);
    return {
      id: matchRow.id,
      title: matchRow.title,
      shortTitle: matchRow.short_title,
      teamA: matchRow.team_a,
      teamACode: matchRow.team_a_code,
      teamAColor: matchRow.team_a_color,
      teamB: matchRow.team_b,
      teamBCode: matchRow.team_b_code,
      teamBColor: matchRow.team_b_color,
      venue: matchRow.venue,
      format: matchRow.format,
      totalOvers: matchRow.total_overs,
      status: matchRow.status,
      currentRound: matchRow.current_round,
      currentInnings: matchRow.current_innings,
      target: matchRow.target,
      toss: matchRow.toss,
      statusText: sb ? sb.statusText : matchRow.status_text,
      lastSeq: matchRow.last_seq,
      autoPlay: simulator.isRunning(matchRow.id) || Boolean(matchRow.auto_play),
      viewers: hub.getViewerCount(matchRow.id),
      scoreboard: sb
        ? {
            innings: sb.currentInnings,
            battingTeam: sb.battingTeam,
            bowlingTeam: sb.bowlingTeam,
            runs: sb.runs,
            wickets: sb.wickets,
            overs: sb.overs,
            totalOvers: sb.totalOvers,
            runRate: sb.runRate,
            target: sb.target,
            runsNeeded: sb.runsNeeded,
            remainingBalls: sb.remainingBalls,
            requiredRunRate: sb.requiredRunRate,
            openPredictionOver: sb.openPredictionOver,
            statusText: sb.statusText,
          }
        : null,
      updatedAt: matchRow.updated_at,
    };
  }

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      instanceId: hub.instanceId,
      pubsubMode: hub.pubsubMode,
      llmEnabled: config.hasLlmKey,
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  // --- Auth (M1) ---
  app.post('/api/auth/signup', (req, res) => {
    const { email, password, name } = req.body || {};
    if (!email || typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }

    const existing = db.getUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    // Security invariant: public signup ALWAYS creates role "fan", ignoring client-supplied role.
    const created = db.createUser({ email, password, name: name.trim().slice(0, 60), role: 'fan' });
    const user = sanitizeUser(created);
    const token = signToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
    return res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const userRow = db.getUserByEmail(email);
    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = sanitizeUser(userRow);
    const token = signToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
    return res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: sanitizeUser(req.user) });
  });

  // --- Matches & Live Feed (M2 / M3) ---
  app.get('/api/matches', (_req, res) => {
    const matches = db.listMatches().map(formatMatchSummary);
    res.json({ matches });
  });

  app.get('/api/matches/:id', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const scoreboard = simulator.getScoreboard(matchRow.id);
    res.json({
      match: formatMatchSummary(matchRow),
      scoreboard,
      viewers: hub.getViewerCount(matchRow.id),
      simulatorRunning: simulator.isRunning(matchRow.id),
    });
  });

  app.get('/api/matches/:id/scoreboard', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    res.json({ scoreboard: simulator.getScoreboard(matchRow.id) });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const sinceRaw = req.query.since;
    let since = 0;
    if (sinceRaw !== undefined && sinceRaw !== '') {
      const parsed = Number(sinceRaw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return res.status(400).json({ error: 'Query parameter "since" must be a non-negative integer.' });
      }
      since = Math.floor(parsed);
    }
    const balls = db.getBallsSince(matchRow.id, since);
    res.json({
      matchId: matchRow.id,
      since,
      lastSeq: matchRow.last_seq,
      count: balls.length,
      balls,
    });
  });

  app.get('/api/matches/:id/summary', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const summaries = db.getInningsSummaries(matchRow.id, matchRow.current_round);
    res.json({ matchId: matchRow.id, matchRound: matchRow.current_round, summaries });
  });

  app.get('/api/matches/:id/metrics', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    res.json({
      matchId: matchRow.id,
      lastSeq: matchRow.last_seq,
      llmEnabled: config.hasLlmKey,
      ...hub.getMetrics(matchRow.id),
    });
  });

  // --- Predictions & Leaderboard (M4) ---
  app.get('/api/matches/:id/predictions/status', optionalAuth, (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const sb = simulator.getScoreboard(matchRow.id);
    const activeInn = sb.innings[sb.currentInnings];
    const openOver = sb.openPredictionOver;
    const distribution = openOver
      ? db.getPredictionDistribution(matchRow.id, matchRow.current_round, sb.currentInnings, openOver)
      : { '0-5': 0, '6-10': 0, '11+': 0, total: 0 };
    const myPredictions = req.user
      ? db.getUserPredictions(matchRow.id, req.user.id, matchRow.current_round)
      : [];

    res.json({
      matchId: matchRow.id,
      matchRound: matchRow.current_round,
      currentInnings: sb.currentInnings,
      totalOvers: matchRow.total_overs,
      startedMaxOver: activeInn.startedMaxOver,
      openOver,
      distribution,
      myPredictions,
    });
  });

  app.get('/api/matches/:id/predictions/me', requireAuth, (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const predictions = db.getUserPredictions(matchRow.id, req.user.id);
    res.json({ predictions });
  });

  app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const { innings, over, bucket } = req.body || {};
    const innNum = Number(innings);
    const overNum = Number(over);

    if (!Number.isInteger(innNum) || (innNum !== 1 && innNum !== 2)) {
      return res.status(400).json({ error: 'innings must be 1 or 2.' });
    }
    if (!Number.isInteger(overNum) || overNum < 1 || overNum > matchRow.total_overs) {
      return res.status(400).json({ error: `over must be an integer between 1 and ${matchRow.total_overs}.` });
    }
    if (!BUCKETS.includes(bucket)) {
      return res.status(400).json({ error: `bucket must be one of: ${BUCKETS.join(', ')}.` });
    }

    if (matchRow.status === 'completed') {
      return res.status(409).json({ error: 'Match is completed; predictions are closed.' });
    }

    // Lock check: cannot predict a finished innings or an over that has already started
    if (innNum < matchRow.current_innings) {
      return res.status(409).json({ error: `Innings ${innNum} is already completed and locked.` });
    }

    const sb = simulator.getScoreboard(matchRow.id);
    if (innNum === matchRow.current_innings) {
      const activeInn = sb.innings[innNum];
      if (overNum <= activeInn.startedMaxOver) {
        return res.status(409).json({
          error: `Predictions for innings ${innNum}, over ${overNum} are locked because the over has already started.`,
          openOver: sb.openPredictionOver,
        });
      }
    }

    try {
      const prediction = db.createPrediction({
        matchId: matchRow.id,
        matchRound: matchRow.current_round,
        userId: req.user.id,
        innings: innNum,
        over: overNum,
        bucket,
      });
      const distribution = db.getPredictionDistribution(matchRow.id, matchRow.current_round, innNum, overNum);
      return res.status(201).json({ prediction, distribution });
    } catch (err) {
      if (String(err.message).includes('UNIQUE constraint failed')) {
        return res.status(409).json({ error: `You already submitted a prediction for innings ${innNum}, over ${overNum}.` });
      }
      throw err;
    }
  });

  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const leaderboard = db.getLeaderboard(matchRow.id);
    res.json({ matchId: matchRow.id, leaderboard });
  });

  // --- Fan Chat (M5) ---
  app.get('/api/matches/:id/chat', (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const limit = Number(req.query.limit || 50);
    const messages = db.getRecentChatMessages(matchRow.id, limit);
    res.json({ matchId: matchRow.id, messages });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const rawText = req.body?.text;
    if (typeof rawText !== 'string' || !rawText.trim()) {
      return res.status(400).json({ error: 'Message text is required.' });
    }
    const text = rawText.trim();
    if (text.length > 500) {
      return res.status(400).json({ error: 'Message text must be 500 characters or fewer.' });
    }

    // Check deterministic moderation first so blocked abusive posts return 422 cleanly
    // without consuming a valid fan chat rate-limit slot.
    const mod = await moderateChatMessage(text);
    if (!mod.allowed) {
      return res.status(422).json({
        error: mod.reason || 'Message blocked by moderation.',
        category: mod.category,
        flagged: true,
        source: mod.source,
      });
    }

    // Rate limit: 5 messages per 10 seconds per user per match
    const limitKey = `${req.user.id}:${matchRow.id}`;
    const rate = chatLimiter.check(limitKey);
    res.setHeader('X-RateLimit-Limit', String(rate.limit));
    res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Rate limit exceeded: max ${config.chatRateLimitMax} messages per ${Math.round(config.chatRateLimitWindowMs / 1000)} seconds.`,
        retryAfterSeconds: rate.retryAfterSeconds,
      });
    }

    const message = db.insertChatMessage({
      matchId: matchRow.id,
      userId: req.user.id,
      userName: req.user.name,
      userRole: req.user.role,
      text,
    });

    hub.publish(matchRow.id, { type: 'chat', matchId: matchRow.id, message });
    return res.status(201).json({ message });
  });

  // --- Ask the Match AI (M6b) ---
  app.post('/api/matches/:id/ask', optionalAuth, async (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const question = req.body?.question;
    if (typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({ error: 'Question is required.' });
    }
    if (question.length > 400) {
      return res.status(400).json({ error: 'Question must be 400 characters or fewer.' });
    }

    const scoreboard = simulator.getScoreboard(matchRow.id);
    const result = await answerMatchQuestion(question.trim(), scoreboard);
    return res.json(result);
  });

  // --- Admin Simulator Control ---
  app.post('/api/matches/:id/simulate', requireAdmin, (req, res) => {
    const matchRow = db.getMatch(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const body = req.body || {};
    const action = body.action || 'step';

    if (action === 'start') {
      const intervalMs = Number(body.intervalMs || ballIntervalMs);
      const started = simulator.startAuto(matchRow.id, intervalMs);
      return res.json({ status: 'running', started, matchId: matchRow.id });
    }
    if (action === 'pause' || action === 'stop') {
      const stopped = simulator.stopAuto(matchRow.id);
      return res.json({ status: 'paused', stopped, matchId: matchRow.id });
    }
    if (action === 'reset') {
      const updated = simulator.resetMatchRound(matchRow.id);
      return res.json({
        status: 'reset',
        matchId: matchRow.id,
        matchRound: updated.current_round,
        lastSeq: updated.last_seq,
        scoreboard: simulator.getScoreboard(matchRow.id),
      });
    }
    if (action === 'burst') {
      const count = Math.min(20, Math.max(1, Number(body.count || 6)));
      const balls = [];
      for (let i = 0; i < count; i++) {
        balls.push(simulator.stepBall(matchRow.id).ball);
      }
      return res.json({
        status: 'burst',
        count: balls.length,
        balls,
        scoreboard: simulator.getScoreboard(matchRow.id),
      });
    }

    // Default: step 1 delivery (optionally deterministic via body override)
    const { ball, scoreboard, scoredPredictions } = simulator.stepBall(matchRow.id, body.override || body.ball || (
      body.batterRuns !== undefined || body.extraType !== undefined || body.isWicket !== undefined
        ? body
        : null
    ));
    return res.json({ status: 'stepped', ball, scoreboard, scoredPredictions });
  });

  // --- Bonus: Push notification subscription ---
  app.post('/api/push/subscribe', optionalAuth, (req, res) => {
    const { matchId = 'demo', subscription } = req.body || {};
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ error: 'Valid push subscription object is required.' });
    }
    const saved = db.savePushSubscription({
      matchId,
      userId: req.user ? req.user.id : null,
      endpoint: subscription.endpoint,
      keys: subscription.keys || {},
    });
    res.status(201).json({ subscribed: true, id: saved.id });
  });

  // Unknown API routes return JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Serve built React PWA frontend from client/dist
  const clientDistDir = path.resolve(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir, { index: false }));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        name: 'Krikbuzz Live API',
        status: 'ok',
        message: 'Frontend build not found. Run "npm run build" to serve the web client.',
      });
    });
  }

  // Global error handler
  app.use((err, _req, res, _next) => {
    console.error('[API error]:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = http.createServer(app);
  hub.attach(server);

  async function start(port = config.port, host = config.host) {
    await hub.initRedis();
    await new Promise((resolve) => server.listen(port, host, resolve));
    if (autoStart) {
      simulator.startAuto('demo', ballIntervalMs);
    }
    return server.address();
  }

  async function stop() {
    clearInterval(pruneTimer);
    simulator.stopAll();
    await hub.close();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.close();
  }

  return { app, server, db, hub, simulator, start, stop };
}

module.exports = { createApp };
