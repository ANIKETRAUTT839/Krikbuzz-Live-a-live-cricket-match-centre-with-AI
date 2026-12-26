'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { createApp } = require('../server/app');
const config = require('../server/config');

async function loadMergeFn() {
  const modUrl = pathToFileURL(path.resolve(__dirname, '../client/src/scoreboardMerge.js')).href;
  const mod = await import(modUrl);
  return mod.mergeScoreboardSnapshot;
}

function makeFullScoreboard(overrides = {}) {
  return {
    matchId: 'demo',
    matchRound: 1,
    currentInnings: 1,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    runs: 12,
    wickets: 1,
    overs: '1.2',
    totalOvers: 2,
    runRate: 9,
    lastSeq: 8,
    innings: {
      1: {
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 12,
        wickets: 1,
        overs: '1.2',
        runRate: 9,
        battingStats: [{ name: 'Rohit Sharma', runs: 8, balls: 5, fours: 1, sixes: 0, strikeRate: 160, isOut: false, dismissal: 'not out' }],
        bowlingStats: [{ name: 'Mitchell Starc', overs: '1.2', maidens: 0, runs: 12, wickets: 1, economy: 9 }],
        overSummaries: [{ over: 1, runs: 10, wickets: 1, bowler: 'Mitchell Starc' }],
        fallOfWickets: [{ wicketNumber: 1, runs: 6, over: '0.4', batsman: 'Yashasvi Jaiswal' }],
        extras: { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
        dotBalls: 2,
      },
      2: {
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        runs: 0,
        wickets: 0,
        overs: '0.0',
        runRate: 0,
        battingStats: [],
        bowlingStats: [],
        overSummaries: [],
        fallOfWickets: [],
        extras: { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
        dotBalls: 0,
      },
    },
    ...overrides,
  };
}

test('mergeScoreboardSnapshot preserves full innings object during compact live updates', async () => {
  const mergeScoreboardSnapshot = await loadMergeFn();
  const prev = makeFullScoreboard();
  const compactBallSnap = {
    innings: 1,
    battingTeam: 'IND',
    bowlingTeam: 'AUS',
    runs: 18,
    wickets: 1,
    overs: '1.3',
    runRate: 12,
  };

  const next = mergeScoreboardSnapshot(prev, compactBallSnap, 9);
  assert.equal(next.runs, 18);
  assert.equal(next.overs, '1.3');
  assert.equal(next.currentInnings, 1);
  assert.equal(next.lastSeq, 9);
  assert.equal(typeof next.innings, 'object');
  assert.equal(next.innings[1].battingTeam, 'IND');
  assert.equal(next.innings[2].battingTeam, 'AUS');
  assert.equal(next.innings[1].battingStats.length, 1);
});

test('mergeScoreboardSnapshot updates currentInnings to 2 without clobbering innings map', async () => {
  const mergeScoreboardSnapshot = await loadMergeFn();
  const prev = makeFullScoreboard();
  const inn2Compact = {
    innings: 2,
    battingTeam: 'AUS',
    bowlingTeam: 'IND',
    runs: 4,
    wickets: 0,
    overs: '0.1',
    target: 25,
    runRate: 24,
  };

  const next = mergeScoreboardSnapshot(prev, inn2Compact, 13);
  assert.equal(next.currentInnings, 2);
  assert.equal(next.target, 25);
  assert.equal(typeof next.innings, 'object');
  assert.equal(next.innings[1].battingTeam, 'IND');
  assert.equal(next.innings[2].battingTeam, 'AUS');
});

test('mergeScoreboardSnapshot handles null previous state safely', async () => {
  const mergeScoreboardSnapshot = await loadMergeFn();
  const next = mergeScoreboardSnapshot(null, { innings: 1, battingTeam: 'IND', runs: 4, wickets: 0 }, 1);
  assert.equal(next.currentInnings, 1);
  assert.equal(next.innings, undefined);
  assert.equal(next.lastSeq, 1);
});

test('mergeScoreboardSnapshot replaces innings map on full match_reset scoreboard', async () => {
  const mergeScoreboardSnapshot = await loadMergeFn();
  const prev = makeFullScoreboard({ currentInnings: 2, matchRound: 1, runs: 50 });
  const resetFull = makeFullScoreboard({
    matchRound: 2,
    currentInnings: 1,
    runs: 0,
    wickets: 0,
    overs: '0.0',
    lastSeq: 24,
  });
  resetFull.innings[1].runs = 0;
  resetFull.innings[1].battingStats = [];

  const next = mergeScoreboardSnapshot(prev, resetFull, 24);
  assert.equal(next.matchRound, 2);
  assert.equal(next.currentInnings, 1);
  assert.equal(next.runs, 0);
  assert.equal(next.innings[1].battingTeam, 'IND');
  assert.equal(next.innings[1].runs, 0);
  assert.equal(next.innings[2].battingTeam, 'AUS');
});

test('end-to-end simulator: innings 1 -> innings 2 -> match_reset keeps scorecard intact', async (t) => {
  const mergeScoreboardSnapshot = await loadMergeFn();
  const ctx = createApp({ dbPath: ':memory:', autoStart: false, seedBalls: 0 });
  // Set demo match to 2 overs per innings for fast transition test
  ctx.db.raw.prepare('UPDATE matches SET total_overs = 2 WHERE id = ?').run('demo');
  const addr = await ctx.start(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await ctx.stop();
  });

  const adminToken = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
  })
    .then((r) => r.json())
    .then((d) => d.token);

  // Initial full scoreboard load
  let state = await fetch(`${base}/api/matches/demo`)
    .then((r) => r.json())
    .then((d) => d.scoreboard);
  assert.equal(state.innings[1].battingTeam, 'IND');
  assert.equal(state.innings[2].battingTeam, 'AUS');

  // Step 12 legal balls to complete innings 1 (2 overs)
  for (let i = 0; i < 12; i++) {
    const sim = await fetch(`${base}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ batterRuns: 1 }),
    }).then((r) => r.json());
    state = mergeScoreboardSnapshot(state, sim.ball.scoreboard, sim.ball.seq);
    assert.equal(typeof state.innings, 'object');
    assert.equal(state.innings[1].battingTeam, 'IND');
    assert.equal(state.innings[2].battingTeam, 'AUS');
  }

  assert.equal(state.currentInnings, 2);

  // Step 1 ball in innings 2 and verify compact merge
  const inn2Sim = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ batterRuns: 4 }),
  }).then((r) => r.json());
  state = mergeScoreboardSnapshot(state, inn2Sim.ball.scoreboard, inn2Sim.ball.seq);
  assert.equal(state.currentInnings, 2);
  assert.equal(state.innings[1].battingTeam, 'IND');
  assert.equal(state.innings[2].battingTeam, 'AUS');

  // Reset match round and merge full reset scoreboard
  const resetRes = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'reset' }),
  }).then((r) => r.json());
  state = mergeScoreboardSnapshot(state, resetRes.scoreboard, resetRes.lastSeq);
  assert.equal(state.currentInnings, 1);
  assert.equal(state.innings[1].battingTeam, 'IND');
  assert.equal(state.innings[2].battingTeam, 'AUS');
  assert.equal(state.innings[1].runs, 0);
});
