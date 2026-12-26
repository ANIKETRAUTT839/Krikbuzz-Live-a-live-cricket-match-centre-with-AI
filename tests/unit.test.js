'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  runsToBucket,
  scorePrediction,
  formatOvers,
  calcRunRate,
  computeInningsStats,
} = require('../server/scoreboard');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
} = require('../server/auth');
const {
  checkDeterministicModeration,
  verifyNumbersInFacts,
} = require('../server/ai');
const { SlidingWindowRateLimiter } = require('../server/rateLimiter');

test('scoreboard: formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(1), '0.1');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(11), '1.5');
  assert.equal(formatOvers(60), '10.0');
});

test('scoreboard: calcRunRate handles zero balls and decimals accurately', () => {
  assert.equal(calcRunRate(0, 0), 0);
  assert.equal(calcRunRate(12, 6), 12);
  assert.equal(calcRunRate(10, 4), 15);
  assert.equal(calcRunRate(25, 18), 8.33);
});

test('scoreboard: wides and noballs do not increment legal balls or overs', () => {
  const balls = [
    { seq: 1, innings: 1, over: 1, displayOver: '0.1', battingTeam: 'IND', bowlingTeam: 'AUS', batsman: 'Rohit', nonStriker: 'Virat', bowler: 'Starc', runs: 4, batterRuns: 4, extras: 0, extraType: null, isLegal: true, isWicket: false, isFour: true, isSix: false },
    { seq: 2, innings: 1, over: 1, displayOver: '0.1', battingTeam: 'IND', bowlingTeam: 'AUS', batsman: 'Rohit', nonStriker: 'Virat', bowler: 'Starc', runs: 1, batterRuns: 0, extras: 1, extraType: 'wide', isLegal: false, isWicket: false, isFour: false, isSix: false },
    { seq: 3, innings: 1, over: 1, displayOver: '0.1', battingTeam: 'IND', bowlingTeam: 'AUS', batsman: 'Rohit', nonStriker: 'Virat', bowler: 'Starc', runs: 7, batterRuns: 6, extras: 1, extraType: 'noball', isLegal: false, isWicket: false, isFour: false, isSix: true },
    { seq: 4, innings: 1, over: 1, displayOver: '0.2', battingTeam: 'IND', bowlingTeam: 'AUS', batsman: 'Rohit', nonStriker: 'Virat', bowler: 'Starc', runs: 0, batterRuns: 0, extras: 0, extraType: null, isLegal: true, isWicket: true, wicketType: 'bowled', dismissedBatsman: 'Rohit', isFour: false, isSix: false },
  ];

  const stats = computeInningsStats(balls, 10);
  assert.equal(stats.runs, 12);
  assert.equal(stats.wickets, 1);
  assert.equal(stats.legalBalls, 2);
  assert.equal(stats.overs, '0.2');
  assert.equal(stats.runRate, 36);
  assert.equal(stats.extras.wide, 1);
  assert.equal(stats.extras.noball, 1);
  assert.equal(stats.fours, 1);
  assert.equal(stats.sixes, 1);
  assert.equal(stats.battingStats[0].runs, 10); // 4 + 6 (not wide or noball penalty)
  assert.equal(stats.battingStats[0].balls, 3); // legal + noball (not wide)
  assert.equal(stats.bowlingStats[0].wickets, 1);
  assert.equal(stats.bowlingStats[0].runs, 12);
});

test('scoreboard: prediction buckets and scoring (10 exact, 3 adjacent, 0 miss)', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');
  assert.equal(runsToBucket(24), '11+');

  assert.equal(scorePrediction('6-10', 8).points, 10);
  assert.equal(scorePrediction('0-5', 7).points, 3);
  assert.equal(scorePrediction('11+', 9).points, 3);
  assert.equal(scorePrediction('0-5', 14).points, 0);
  assert.equal(scorePrediction('11+', 2).points, 0);
});

test('auth: scrypt password hashing and JWT signing/verification', () => {
  const hash = hashPassword('StrongPass!123');
  assert.equal(verifyPassword('StrongPass!123', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);

  const token = signToken({ sub: 'u-1', role: 'fan' }, 'test-secret', 60);
  const payload = verifyToken(token, 'test-secret');
  assert.equal(payload.sub, 'u-1');
  assert.equal(payload.role, 'fan');
  assert.equal(verifyToken(token, 'wrong-secret'), null);
  assert.equal(verifyToken('tampered.token.here', 'test-secret'), null);
});

test('moderation: blocks profanity, obfuscation, hinglish abuse, and spam; allows cheering', () => {
  assert.equal(checkDeterministicModeration('What a SIX by Virat! Go India!').allowed, true);
  assert.equal(checkDeterministicModeration('Great bowling from Bumrah!!').allowed, true);
  assert.equal(checkDeterministicModeration('you fucking idiot').allowed, false);
  assert.equal(checkDeterministicModeration('f*ck this ump').allowed, false);
  assert.equal(checkDeterministicModeration('b1tch').allowed, false);
  assert.equal(checkDeterministicModeration('chutiya team').allowed, false);
  assert.equal(checkDeterministicModeration('buy guaranteed tips at http://scam.xyz').allowed, false);
});

test('ai guardrail: verifyNumbersInFacts rejects hallucinated numbers', () => {
  const facts = { topScorer: { name: 'Rohit Sharma', runs: 42, balls: 18, strikeRate: 233.3 } };
  assert.equal(verifyNumbersInFacts('Rohit Sharma scored 42 runs off 18 balls.', facts), true);
  assert.equal(verifyNumbersInFacts('Rohit Sharma scored 75 runs off 18 balls.', facts), false);
});

test('rateLimiter: enforces exactly 5 messages per 10s sliding window', () => {
  const limiter = new SlidingWindowRateLimiter(5, 10000);
  const t0 = 100000;
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.check('user1:demo', t0 + i * 100).allowed, true);
  }
  const blocked = limiter.check('user1:demo', t0 + 1000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  // After 10s window elapses, allowed again
  assert.equal(limiter.check('user1:demo', t0 + 10001).allowed, true);
});
