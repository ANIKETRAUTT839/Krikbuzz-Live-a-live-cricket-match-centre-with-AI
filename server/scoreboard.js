'use strict';

const BUCKETS = ['0-5', '6-10', '11+'];

function runsToBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function scorePrediction(predictedBucket, actualRuns) {
  const actualBucket = runsToBucket(actualRuns);
  const predIdx = BUCKETS.indexOf(predictedBucket);
  const actualIdx = BUCKETS.indexOf(actualBucket);
  if (predIdx === -1 || actualIdx === -1) {
    return { points: 0, actualBucket, outcome: 'invalid' };
  }
  const diff = Math.abs(predIdx - actualIdx);
  if (diff === 0) return { points: 10, actualBucket, outcome: 'exact' };
  if (diff === 1) return { points: 3, actualBucket, outcome: 'adjacent' };
  return { points: 0, actualBucket, outcome: 'miss' };
}

function formatOvers(legalBalls) {
  const balls = Math.max(0, Number(legalBalls) || 0);
  const completed = Math.floor(balls / 6);
  const rem = balls % 6;
  return `${completed}.${rem}`;
}

function calcRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

function formatBallChip(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.batterRuns > 0 ? `${ball.runs}Nb` : 'Nb';
  if (ball.extraType === 'legbye') return `${ball.runs}Lb`;
  if (ball.extraType === 'bye') return `${ball.runs}B`;
  return String(ball.runs);
}

function computeInningsStats(balls, totalOvers = 10) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dotBalls = 0;
  const extras = { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 };

  const battersMap = new Map();
  const bowlersMap = new Map();
  const oversMap = new Map();
  const fallOfWickets = [];

  let battingTeam = null;
  let bowlingTeam = null;
  let lastBall = null;
  let startedMaxOver = 0;
  let completedOvers = 0;
  let currentPartnershipRuns = 0;
  let currentPartnershipBalls = 0;
  let currentPartnershipPlayers = [];

  function ensureBatter(name) {
    if (!name) return null;
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: 'not out',
      });
    }
    return battersMap.get(name);
  }

  function ensureBowler(name) {
    if (!name) return null;
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        maidens: 0,
        runs: 0,
        wickets: 0,
        wides: 0,
        noballs: 0,
        economy: 0,
      });
    }
    return bowlersMap.get(name);
  }

  for (const ball of balls) {
    if (!battingTeam) battingTeam = ball.battingTeam;
    if (!bowlingTeam) bowlingTeam = ball.bowlingTeam;

    runs += ball.runs;
    if (ball.isLegal) legalBalls += 1;
    if (ball.isWicket) wickets += 1;
    if (ball.isFour) fours += 1;
    if (ball.isSix) sixes += 1;
    if (ball.isLegal && ball.runs === 0 && !ball.isWicket) dotBalls += 1;

    if (ball.extras > 0) {
      extras.total += ball.extras;
      if (ball.extraType === 'wide') extras.wide += ball.extras;
      else if (ball.extraType === 'noball') extras.noball += ball.extras;
      else if (ball.extraType === 'bye') extras.bye += ball.extras;
      else if (ball.extraType === 'legbye') extras.legbye += ball.extras;
    }

    const batter = ensureBatter(ball.batsman);
    if (ball.nonStriker) ensureBatter(ball.nonStriker);
    if (batter) {
      batter.runs += ball.batterRuns;
      if (ball.extraType !== 'wide') batter.balls += 1;
      if (ball.isFour) batter.fours += 1;
      if (ball.isSix) batter.sixes += 1;
      batter.strikeRate = batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;
    }

    const bowler = ensureBowler(ball.bowler);
    if (bowler) {
      const bowlerConceded = ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : ball.runs;
      bowler.runs += bowlerConceded;
      if (ball.isLegal) bowler.legalBalls += 1;
      if (ball.extraType === 'wide') bowler.wides += ball.extras;
      if (ball.extraType === 'noball') bowler.noballs += ball.extras;
      if (ball.isWicket && ball.wicketType !== 'run out') {
        bowler.wickets += 1;
      }
      bowler.overs = formatOvers(bowler.legalBalls);
      bowler.economy = bowler.legalBalls > 0 ? Number(((bowler.runs / bowler.legalBalls) * 6).toFixed(2)) : 0;
    }

    if (ball.isWicket) {
      const dismissedName = ball.dismissedBatsman || ball.batsman;
      const dismissed = ensureBatter(dismissedName);
      if (dismissed) {
        dismissed.isOut = true;
        dismissed.dismissal =
          ball.wicketType === 'run out'
            ? 'run out'
            : ball.wicketType === 'bowled'
              ? `b ${ball.bowler}`
              : ball.wicketType === 'lbw'
                ? `lbw b ${ball.bowler}`
                : ball.wicketType === 'stumped'
                  ? `st b ${ball.bowler}`
                  : `c & b ${ball.bowler}`;
        if (ball.wicketType === 'caught') {
          dismissed.dismissal = `c field b ${ball.bowler}`;
        }
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        runs,
        over: ball.displayOver,
        batsman: dismissedName,
        bowler: ball.bowler,
        wicketType: ball.wicketType || 'out',
      });
      currentPartnershipRuns = 0;
      currentPartnershipBalls = 0;
      currentPartnershipPlayers = [];
    } else {
      currentPartnershipRuns += ball.runs;
      if (ball.isLegal) currentPartnershipBalls += 1;
      currentPartnershipPlayers = [ball.batsman, ball.nonStriker].filter(Boolean);
    }

    const overKey = ball.over;
    if (overKey > startedMaxOver) startedMaxOver = overKey;
    if (!oversMap.has(overKey)) {
      oversMap.set(overKey, {
        over: overKey,
        bowler: ball.bowler,
        runs: 0,
        bowlerRuns: 0,
        wickets: 0,
        legalBalls: 0,
        chips: [],
        completed: false,
        cumulativeRuns: 0,
        cumulativeWickets: 0,
        bucket: '0-5',
      });
    }
    const ov = oversMap.get(overKey);
    ov.runs += ball.runs;
    ov.bowlerRuns += ball.extraType === 'bye' || ball.extraType === 'legbye' ? 0 : ball.runs;
    if (ball.isWicket) ov.wickets += 1;
    if (ball.isLegal) ov.legalBalls += 1;
    ov.chips.push(formatBallChip(ball));
    ov.cumulativeRuns = runs;
    ov.cumulativeWickets = wickets;
    ov.bucket = runsToBucket(ov.runs);
    if (ov.legalBalls === 6) {
      ov.completed = true;
      completedOvers = Math.max(completedOvers, overKey);
    }

    lastBall = ball;
  }

  // Compute maidens
  for (const ov of oversMap.values()) {
    if (ov.completed && ov.bowlerRuns === 0) {
      const b = bowlersMap.get(ov.bowler);
      if (b) b.maidens += 1;
    }
  }

  const battingStats = Array.from(battersMap.values());
  const bowlingStats = Array.from(bowlersMap.values());
  const overSummaries = Array.from(oversMap.values()).sort((a, b) => a.over - b.over);

  const topScorer = [...battingStats].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const bestBowler = [...bowlingStats].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const highestOver = [...overSummaries].sort((a, b) => b.runs - a.runs)[0] || null;

  const activeOverObj = overSummaries.find((o) => !o.completed);
  const currentOverBalls = activeOverObj ? activeOverObj.chips : [];
  const nextPredictionOver = startedMaxOver === 0
    ? 1
    : activeOverObj
      ? startedMaxOver + 1
      : completedOvers + 1;

  return {
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    totalOvers,
    runRate: calcRunRate(runs, legalBalls),
    fours,
    sixes,
    dotBalls,
    extras,
    battingStats,
    bowlingStats,
    overSummaries,
    fallOfWickets,
    topScorer,
    bestBowler,
    highestOver,
    currentPartnership: {
      runs: currentPartnershipRuns,
      balls: currentPartnershipBalls,
      players: currentPartnershipPlayers,
    },
    currentOverBalls,
    startedMaxOver,
    completedOvers,
    openPredictionOver: nextPredictionOver <= totalOvers ? nextPredictionOver : null,
    isComplete: wickets >= 10 || legalBalls >= totalOvers * 6,
    lastBall,
  };
}

function buildMatchScoreboard(matchRow, roundBalls, inningsSummaries = []) {
  const inn1Balls = roundBalls.filter((b) => b.innings === 1);
  const inn2Balls = roundBalls.filter((b) => b.innings === 2);

  const inn1 = computeInningsStats(inn1Balls, matchRow.total_overs);
  const inn2 = computeInningsStats(inn2Balls, matchRow.total_overs);

  if (!inn1.battingTeam) {
    inn1.battingTeam = matchRow.team_a_code;
    inn1.bowlingTeam = matchRow.team_b_code;
  }
  if (!inn2.battingTeam) {
    inn2.battingTeam = matchRow.team_b_code;
    inn2.bowlingTeam = matchRow.team_a_code;
  }

  const currentInnings = matchRow.current_innings || 1;
  const active = currentInnings === 2 ? inn2 : inn1;
  const target = matchRow.target || (currentInnings === 2 ? inn1.runs + 1 : null);
  const totalBalls = matchRow.total_overs * 6;
  const remainingBalls = Math.max(0, totalBalls - active.legalBalls);
  const runsNeeded = target !== null ? Math.max(0, target - active.runs) : null;
  const requiredRunRate =
    currentInnings === 2 && target !== null && remainingBalls > 0 && runsNeeded > 0
      ? Number(((runsNeeded / remainingBalls) * 6).toFixed(2))
      : 0;

  let statusText = matchRow.status_text || matchRow.toss || 'Live';
  if (currentInnings === 2 && target !== null && matchRow.status === 'live') {
    if (runsNeeded <= 0) {
      statusText = `${active.battingTeam} won by ${10 - active.wickets} wickets`;
    } else if (remainingBalls === 0 || active.wickets >= 10) {
      if (active.runs === target - 1) statusText = 'Match tied!';
      else statusText = `${inn1.battingTeam} won by ${target - 1 - active.runs} runs`;
    } else {
      statusText = `${active.battingTeam} need ${runsNeeded} runs in ${remainingBalls} balls (RRR ${requiredRunRate.toFixed(2)})`;
    }
  }

  // Recent 12 balls across the current round (newest first for feed convenience)
  const recentBalls = roundBalls.slice(-12).reverse();

  return {
    matchId: matchRow.id,
    matchRound: matchRow.current_round,
    status: matchRow.status,
    statusText,
    currentInnings,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    runs: active.runs,
    wickets: active.wickets,
    legalBalls: active.legalBalls,
    overs: active.overs,
    totalOvers: matchRow.total_overs,
    runRate: active.runRate,
    target,
    runsNeeded,
    remainingBalls,
    requiredRunRate,
    fours: active.fours,
    sixes: active.sixes,
    extras: active.extras,
    currentOverBalls: active.currentOverBalls,
    currentPartnership: active.currentPartnership,
    startedMaxOver: active.startedMaxOver,
    completedOvers: active.completedOvers,
    openPredictionOver: active.openPredictionOver,
    topScorer: active.topScorer,
    bestBowler: active.bestBowler,
    battingStats: active.battingStats,
    bowlingStats: active.bowlingStats,
    overSummaries: active.overSummaries,
    fallOfWickets: active.fallOfWickets,
    lastBall: active.lastBall,
    innings: {
      1: {
        battingTeam: inn1.battingTeam,
        bowlingTeam: inn1.bowlingTeam,
        runs: inn1.runs,
        wickets: inn1.wickets,
        legalBalls: inn1.legalBalls,
        overs: inn1.overs,
        runRate: inn1.runRate,
        fours: inn1.fours,
        sixes: inn1.sixes,
        dotBalls: inn1.dotBalls,
        extras: inn1.extras,
        battingStats: inn1.battingStats,
        bowlingStats: inn1.bowlingStats,
        overSummaries: inn1.overSummaries,
        fallOfWickets: inn1.fallOfWickets,
        topScorer: inn1.topScorer,
        bestBowler: inn1.bestBowler,
        highestOver: inn1.highestOver,
      },
      2: {
        battingTeam: inn2.battingTeam,
        bowlingTeam: inn2.bowlingTeam,
        runs: inn2.runs,
        wickets: inn2.wickets,
        legalBalls: inn2.legalBalls,
        overs: inn2.overs,
        runRate: inn2.runRate,
        fours: inn2.fours,
        sixes: inn2.sixes,
        dotBalls: inn2.dotBalls,
        extras: inn2.extras,
        battingStats: inn2.battingStats,
        bowlingStats: inn2.bowlingStats,
        overSummaries: inn2.overSummaries,
        fallOfWickets: inn2.fallOfWickets,
        topScorer: inn2.topScorer,
        bestBowler: inn2.bestBowler,
        highestOver: inn2.highestOver,
      },
    },
    inningsSummaries,
    recentBalls,
    lastSeq: matchRow.last_seq,
  };
}

function buildCompactSnapshot(scoreboard) {
  return {
    innings: scoreboard.currentInnings,
    battingTeam: scoreboard.battingTeam,
    bowlingTeam: scoreboard.bowlingTeam,
    runs: scoreboard.runs,
    wickets: scoreboard.wickets,
    legalBalls: scoreboard.legalBalls,
    overs: scoreboard.overs,
    totalOvers: scoreboard.totalOvers,
    runRate: scoreboard.runRate,
    target: scoreboard.target,
    runsNeeded: scoreboard.runsNeeded,
    remainingBalls: scoreboard.remainingBalls,
    requiredRunRate: scoreboard.requiredRunRate,
    currentOverBalls: scoreboard.currentOverBalls,
    openPredictionOver: scoreboard.openPredictionOver,
    statusText: scoreboard.statusText,
  };
}

module.exports = {
  BUCKETS,
  runsToBucket,
  scorePrediction,
  formatOvers,
  calcRunRate,
  formatBallChip,
  computeInningsStats,
  buildMatchScoreboard,
  buildCompactSnapshot,
};
