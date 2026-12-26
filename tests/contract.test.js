'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createApp } = require('../server/app');
const config = require('../server/config');

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitFor(predicate, timeoutMs = 4000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

test('full required API & WebSocket contract suite', async (t) => {
  const ctx = createApp({
    dbPath: ':memory:',
    autoStart: false,
    seedBalls: 0,
  });
  const addr = await ctx.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  const wsBase = `ws://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await ctx.stop();
  });

  // 1. Health contract
  const healthRes = await fetch(`${base}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.status, 'ok');

  // 2. Auth signup (client tries to escalate role to admin — MUST remain fan!)
  const signupRes = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'fan1@example.com',
      password: 'Password123',
      name: 'Fan One',
      role: 'admin',
    }),
  });
  assert.equal(signupRes.status, 201);
  const signup = await signupRes.json();
  assert.ok(signup.token);
  assert.equal(signup.user.role, 'fan');
  const fanToken = signup.token;

  // Duplicate signup rejected
  const dupRes = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan1@example.com', password: 'Password123', name: 'Dup' }),
  });
  assert.equal(dupRes.status, 409);

  // Fan login works
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan1@example.com', password: 'Password123' }),
  });
  assert.equal(loginRes.status, 200);
  const login = await loginRes.json();
  assert.ok(login.token);
  assert.equal(login.user.email, 'fan1@example.com');

  // Admin login works
  const adminLoginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  });
  assert.equal(adminLoginRes.status, 200);
  const adminLogin = await adminLoginRes.json();
  assert.equal(adminLogin.user.role, 'admin');
  const adminToken = adminLogin.token;

  // 3. RBAC: simulate is admin only
  const unauthSim = await fetch(`${base}/api/matches/demo/simulate`, { method: 'POST' });
  assert.equal(unauthSim.status, 401);

  const fanSim = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
  });
  assert.equal(fanSim.status, 403);

  // 4. GET /api/matches includes "demo"
  const matchesRes = await fetch(`${base}/api/matches`);
  assert.equal(matchesRes.status, 200);
  const matches = await matchesRes.json();
  assert.ok(Array.isArray(matches.matches));
  assert.ok(matches.matches.some((m) => m.id === 'demo'));

  // 5. Predictions: fan predicts over 1 (bucket "6-10") before it starts
  const predRes = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  assert.equal(predRes.status, 201);

  // Double prediction prevented (409)
  const doublePred = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
  });
  assert.equal(doublePred.status, 409);

  // Invalid bucket rejected (400)
  const badBucket = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 2, bucket: '20+' }),
  });
  assert.equal(badBucket.status, 400);

  // Admin simulates 6 legal balls for over 1 totalling exactly 8 runs (bucket "6-10" -> 10 points!)
  const deliveries = [
    { batterRuns: 4 },
    { batterRuns: 0 },
    { batterRuns: 1 },
    { batterRuns: 2 },
    { batterRuns: 1 },
    { batterRuns: 0 },
  ];
  for (const d of deliveries) {
    const sim = await fetch(`${base}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(d),
    });
    assert.equal(sim.status, 200);
  }

  // Late prediction for already-started over 1 is locked (409)
  const latePred = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  assert.equal(latePred.status, 409);

  // Leaderboard awards exactly 10 points for exact bucket match
  const lbRes = await fetch(`${base}/api/matches/demo/leaderboard`);
  assert.equal(lbRes.status, 200);
  const lb = await lbRes.json();
  assert.equal(lb.leaderboard.length, 1);
  assert.equal(lb.leaderboard[0].points, 10);
  assert.equal(lb.leaderboard[0].exactHits, 1);

  // 6. GET /api/matches/demo/balls?since=2 returns seq 3,4,5,6 strictly in order
  const ballsRes = await fetch(`${base}/api/matches/demo/balls?since=2`);
  assert.equal(ballsRes.status, 200);
  const ballsData = await ballsRes.json();
  assert.deepEqual(
    ballsData.balls.map((b) => b.seq),
    [3, 4, 5, 6]
  );

  // 7. WebSocket replay-before-live guarantees ordered missed balls + live ball
  const { ws, messages } = await openWs(`${wsBase}/ws?matchId=demo&since=2`);
  await waitFor(() => messages.filter((m) => m.type === 'ball').length === 4);

  // Trigger a live ball (seq 7) while connected
  const liveSim = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ batterRuns: 6 }),
  });
  assert.equal(liveSim.status, 200);

  await waitFor(() => messages.filter((m) => m.type === 'ball').length === 5);
  const ballSeqs = messages.filter((m) => m.type === 'ball').map((m) => m.seq);
  assert.deepEqual(ballSeqs, [3, 4, 5, 6, 7]);
  ws.close();

  // 8. Chat moderation (422) & rate limit (5 per 10s -> 6th returns 429)
  const abuseRes = await fetch(`${base}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'shut up you fucking idiot' }),
  });
  assert.equal(abuseRes.status, 422);

  for (let i = 1; i <= 5; i++) {
    const okChat = await fetch(`${base}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: `Go India! cheer #${i}` }),
    });
    assert.equal(okChat.status, 201);
  }
  const rateLimited = await fetch(`${base}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'message 6 should be rate limited' }),
  });
  assert.equal(rateLimited.status, 429);

  // 9. Ask the Match AI: grounded answer & unanswerable refusal
  const askTop = await fetch(`${base}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'who is the top scorer?' }),
  });
  assert.equal(askTop.status, 200);
  const askTopData = await askTop.json();
  assert.equal(typeof askTopData.answer, 'string');
  assert.equal(askTopData.refused, false);
  assert.match(askTopData.answer, /Rohit Sharma|Yashasvi Jaiswal/);

  const askRefuse = await fetch(`${base}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is Virat Kohli career Test average and who will win?' }),
  });
  assert.equal(askRefuse.status, 200);
  const askRefuseData = await askRefuse.json();
  assert.equal(askRefuseData.refused, true);
});

test('realtime fan-out: 50 concurrent WebSocket clients receive ball within 1s', async (t) => {
  const ctx = createApp({
    dbPath: ':memory:',
    autoStart: false,
    seedBalls: 3,
  });
  const addr = await ctx.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  const wsBase = `ws://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await ctx.stop();
  });

  const adminLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  }).then((r) => r.json());

  const CLIENT_COUNT = 50;
  const clients = await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () => openWs(`${wsBase}/ws?matchId=demo&since=0`))
  );

  // Wait for all 50 clients to finish initial replay of 3 seeded balls
  const replayedOk = await waitFor(
    () => clients.every((c) => c.messages.filter((m) => m.type === 'ball').length === 3),
    5000
  );
  assert.equal(replayedOk, true, 'All 50 clients should receive replayed balls 1..3');

  // Broadcast live ball #4 and measure wall-clock latency across ALL 50 clients
  const tStart = Date.now();
  const simRes = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminLogin.token}` },
    body: JSON.stringify({ batterRuns: 4 }),
  });
  assert.equal(simRes.status, 200);

  const allReceived = await waitFor(
    () => clients.every((c) => c.messages.some((m) => m.type === 'ball' && m.seq === 4)),
    1000,
    10
  );
  const elapsedMs = Date.now() - tStart;

  for (const c of clients) {
    assert.deepEqual(
      c.messages.filter((m) => m.type === 'ball').map((m) => m.seq),
      [1, 2, 3, 4]
    );
    c.ws.close();
  }

  assert.equal(allReceived, true, `All ${CLIENT_COUNT} clients must receive ball #4 within 1000ms (actual: ${elapsedMs}ms)`);
  assert.ok(elapsedMs < 1000, `Expected fan-out < 1000ms, got ${elapsedMs}ms`);
});
