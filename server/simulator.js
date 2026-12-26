'use strict';

const config = require('./config');
const { MATCH_PRESETS } = require('./teams');
const { buildMatchScoreboard, buildCompactSnapshot, computeInningsStats } = require('./scoreboard');
const { generateGroundedCommentary, generateLlmCommentary, generateInningsSummary } = require('./ai');

function pickWeighted(items) {
  const total = items.reduce((sum, item) => sum + item.w, 0);
  let r = Math.random() * total;
  for (const item of items) {
    r -= item.w;
    if (r <= 0) return item.v;
  }
  return items[items.length - 1].v;
}

class MatchSimulator {
  constructor(db, hub) {
    this.db = db;
    this.hub = hub;
    this.timers = new Map(); // matchId -> intervalId
    this.roundState = new Map(); // matchId -> live crease state
    this.resetTimeouts = new Map(); // matchId -> timeoutId
    this.stepping = new Set(); // prevent overlapping async ticks per match
  }

  _getPreset(matchId) {
    return MATCH_PRESETS[matchId] || MATCH_PRESETS.demo;
  }

  _getBattingBowlingTeams(matchRow, innings) {
    if (innings === 1) {
      return { battingTeam: matchRow.team_a_code, bowlingTeam: matchRow.team_b_code };
    }
    return { battingTeam: matchRow.team_b_code, bowlingTeam: matchRow.team_a_code };
  }

  _reconstructCreaseState(matchRow, innings) {
    const preset = this._getPreset(matchRow.id);
    const { battingTeam, bowlingTeam } = this._getBattingBowlingTeams(matchRow, innings);
    const battersList = preset.squads[battingTeam]?.batters || ['Batter 1', 'Batter 2', 'Batter 3', 'Batter 4', 'Batter 5', 'Batter 6', 'Batter 7', 'Batter 8', 'Batter 9', 'Batter 10', 'Batter 11'];
    const bowlersList = preset.squads[bowlingTeam]?.bowlers || ['Bowler 1', 'Bowler 2', 'Bowler 3', 'Bowler 4', 'Bowler 5'];

    const roundBalls = this.db.getRoundBalls(matchRow.id, matchRow.current_round);
    const innBalls = roundBalls.filter((b) => b.innings === innings);

    let striker = battersList[0];
    let nonStriker = battersList[1];
    let nextBatterIdx = 2;
    let legalBalls = 0;
    let lastBowler = null;
    let bowlerIdx = 0;
    let currentBowler = bowlersList[0];
    const dismissedSet = new Set();

    for (const ball of innBalls) {
      striker = ball.batsman;
      nonStriker = ball.nonStriker;
      currentBowler = ball.bowler;
      if (ball.isLegal) legalBalls += 1;

      if (ball.isWicket) {
        const victim = ball.dismissedBatsman || ball.batsman;
        dismissedSet.add(victim);
        const replacement = battersList.find((name) => !dismissedSet.has(name) && name !== striker && name !== nonStriker) || `Batter ${nextBatterIdx + 1}`;
        nextBatterIdx = Math.min(battersList.length, nextBatterIdx + 1);
        if (victim === striker) striker = replacement;
        else nonStriker = replacement;
      }

      // Rotate strike on odd runs scored by bat or byes/legbyes
      const runningRuns = ball.extraType === 'wide' ? Math.max(0, ball.runs - 1) : ball.extraType === 'noball' ? ball.batterRuns : ball.runs;
      if (runningRuns % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }

      // End of over swap & next bowler
      if (ball.isLegal && legalBalls % 6 === 0) {
        [striker, nonStriker] = [nonStriker, striker];
        lastBowler = currentBowler;
        bowlerIdx = (bowlersList.indexOf(currentBowler) + 1) % bowlersList.length;
        if (bowlersList[bowlerIdx] === lastBowler && bowlersList.length > 1) {
          bowlerIdx = (bowlerIdx + 1) % bowlersList.length;
        }
        currentBowler = bowlersList[bowlerIdx];
      }
    }

    return {
      innings,
      battingTeam,
      bowlingTeam,
      battersList,
      bowlersList,
      dismissedSet,
      striker,
      nonStriker,
      currentBowler,
      legalBalls,
    };
  }

  _getState(matchRow) {
    const existing = this.roundState.get(matchRow.id);
    if (existing && existing.innings === matchRow.current_innings && existing.matchRound === matchRow.current_round) {
      return existing;
    }
    const state = this._reconstructCreaseState(matchRow, matchRow.current_innings);
    state.matchRound = matchRow.current_round;
    this.roundState.set(matchRow.id, state);
    return state;
  }

  getScoreboard(matchId) {
    const matchRow = this.db.getMatch(matchId);
    if (!matchRow) return null;
    const roundBalls = this.db.getRoundBalls(matchId, matchRow.current_round);
    const summaries = this.db.getInningsSummaries(matchId, matchRow.current_round);
    return buildMatchScoreboard(matchRow, roundBalls, summaries);
  }

  _generateDeliveryOutcome(state, override = null) {
    if (override && typeof override === 'object' && Object.keys(override).length > 0) {
      const extraType = override.extraType || null;
      const isLegal = extraType !== 'wide' && extraType !== 'noball';
      const isWicket = Boolean(override.isWicket);
      let batterRuns = Number.isFinite(Number(override.batterRuns)) ? Math.max(0, Number(override.batterRuns)) : 0;
      let extras = Number.isFinite(Number(override.extras)) ? Math.max(0, Number(override.extras)) : 0;
      if (extraType === 'wide' && extras === 0) extras = 1;
      if (extraType === 'noball' && extras === 0) extras = 1;
      if ((extraType === 'bye' || extraType === 'legbye') && extras === 0) {
        extras = Math.max(1, batterRuns || 1);
        batterRuns = 0;
      }
      const runs = batterRuns + extras;
      const wicketType = isWicket ? override.wicketType || 'caught' : null;
      const batsman = override.batsman || state.striker;
      const bowler = override.bowler || state.currentBowler;
      return {
        batsman,
        nonStriker: state.nonStriker,
        bowler,
        runs,
        batterRuns,
        extras,
        extraType,
        isLegal,
        isWicket,
        wicketType,
        dismissedBatsman: isWicket ? override.dismissedBatsman || batsman : null,
        isFour: batterRuns === 4 && extraType !== 'bye' && extraType !== 'legbye',
        isSix: batterRuns === 6 && extraType !== 'bye' && extraType !== 'legbye',
      };
    }

    // Realistic exciting T10 delivery probabilities
    const kind = pickWeighted([
      { v: '0', w: 23 },
      { v: '1', w: 30 },
      { v: '2', w: 11 },
      { v: '3', w: 2 },
      { v: '4', w: 12 },
      { v: '6', w: 7 },
      { v: 'wicket', w: 6 },
      { v: 'wide', w: 4 },
      { v: 'noball', w: 2 },
      { v: 'legbye', w: 2 },
      { v: 'bye', w: 1 },
    ]);

    let batterRuns = 0;
    let extras = 0;
    let extraType = null;
    let isLegal = true;
    let isWicket = false;
    let wicketType = null;

    if (kind === 'wicket') {
      isWicket = true;
      wicketType = pickWeighted([
        { v: 'caught', w: 50 },
        { v: 'bowled', w: 22 },
        { v: 'lbw', w: 14 },
        { v: 'run out', w: 9 },
        { v: 'stumped', w: 5 },
      ]);
    } else if (kind === 'wide') {
      extraType = 'wide';
      extras = Math.random() < 0.08 ? 2 : 1;
      isLegal = false;
    } else if (kind === 'noball') {
      extraType = 'noball';
      extras = 1;
      batterRuns = pickWeighted([
        { v: 0, w: 35 },
        { v: 1, w: 35 },
        { v: 4, w: 18 },
        { v: 6, w: 12 },
      ]);
      isLegal = false;
    } else if (kind === 'legbye') {
      extraType = 'legbye';
      extras = Math.random() < 0.2 ? 2 : 1;
    } else if (kind === 'bye') {
      extraType = 'bye';
      extras = 1;
    } else {
      batterRuns = Number(kind);
    }

    const runs = batterRuns + extras;
    return {
      batsman: state.striker,
      nonStriker: state.nonStriker,
      bowler: state.currentBowler,
      runs,
      batterRuns,
      extras,
      extraType,
      isLegal,
      isWicket,
      wicketType,
      dismissedBatsman: isWicket ? state.striker : null,
      isFour: batterRuns === 4,
      isSix: batterRuns === 6,
    };
  }

  stepBall(matchId, override = null) {
    let matchRow = this.db.getMatch(matchId);
    if (!matchRow) throw new Error(`Match '${matchId}' not found`);

    // If match is completed and admin manually steps (or timer hits), reset cleanly into a new round with monotonic seq
    if (matchRow.status === 'completed') {
      matchRow = this.resetMatchRound(matchId);
    }

    const state = this._getState(matchRow);
    const overNum = Math.floor(state.legalBalls / 6) + 1;
    const delivery = this._generateDeliveryOutcome(state, override);

    const newLegalBalls = state.legalBalls + (delivery.isLegal ? 1 : 0);
    const ballInOver = delivery.isLegal ? ((newLegalBalls - 1) % 6) + 1 : (state.legalBalls % 6);
    const displayOver = delivery.isLegal
      ? `${Math.floor((newLegalBalls - 1) / 6)}.${((newLegalBalls - 1) % 6) + 1}`
      : `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`;

    const baseBall = {
      matchId,
      matchRound: matchRow.current_round,
      innings: matchRow.current_innings,
      over: overNum,
      ballInOver,
      displayOver,
      battingTeam: state.battingTeam,
      bowlingTeam: state.bowlingTeam,
      ...delivery,
      commentarySource: 'grounded',
    };
    baseBall.commentary = generateGroundedCommentary(baseBall);

    // Insert ball immediately with strictly increasing seq
    const savedBall = this.db.insertBall(baseBall);

    // Advance crease state in memory
    state.legalBalls = newLegalBalls;
    if (delivery.isWicket) {
      const victim = delivery.dismissedBatsman || state.striker;
      state.dismissedSet.add(victim);
      const nextBatter = state.battersList.find(
        (name) => !state.dismissedSet.has(name) && name !== state.striker && name !== state.nonStriker
      );
      if (nextBatter) {
        if (victim === state.striker) state.striker = nextBatter;
        else state.nonStriker = nextBatter;
      }
    }

    const runningRuns =
      delivery.extraType === 'wide'
        ? Math.max(0, delivery.runs - 1)
        : delivery.extraType === 'noball'
          ? delivery.batterRuns
          : delivery.runs;
    if (runningRuns % 2 === 1) {
      [state.striker, state.nonStriker] = [state.nonStriker, state.striker];
    }

    const overCompleted = delivery.isLegal && newLegalBalls % 6 === 0;
    if (overCompleted) {
      [state.striker, state.nonStriker] = [state.nonStriker, state.striker];
      const nextIdx = (state.bowlersList.indexOf(state.currentBowler) + 1) % state.bowlersList.length;
      state.currentBowler = state.bowlersList[nextIdx];
    }

    // Build authoritative scoreboard from DB
    const roundBalls = this.db.getRoundBalls(matchId, matchRow.current_round);
    const innBalls = roundBalls.filter((b) => b.innings === matchRow.current_innings);
    const innStats = computeInningsStats(innBalls, matchRow.total_overs);

    const inningsEnded =
      innStats.isComplete ||
      (matchRow.current_innings === 2 && matchRow.target !== null && innStats.runs >= matchRow.target);

    // Score predictions when an over completes (or innings ends mid-over)
    let scoredPredictions = [];
    if (overCompleted || inningsEnded) {
      const actualOverRuns = this.db.getOverRuns(matchId, matchRow.current_round, matchRow.current_innings, overNum);
      scoredPredictions = this.db.scoreOverPredictions(
        matchId,
        matchRow.current_round,
        matchRow.current_innings,
        overNum,
        actualOverRuns
      );
    }

    // Check innings / match transitions
    let completedInningsNumber = null;
    let matchCompleted = false;
    if (inningsEnded) {
      completedInningsNumber = matchRow.current_innings;
      if (matchRow.current_innings === 1) {
        const target = innStats.runs + 1;
        matchRow = this.db.updateMatchState(matchId, {
          currentInnings: 2,
          target,
          statusText: `${matchRow.team_b_code} need ${target} runs in ${matchRow.total_overs * 6} balls`,
        });
        this.roundState.delete(matchId);
      } else {
        matchCompleted = true;
        let resultText = 'Match tied!';
        if (innStats.runs >= matchRow.target) {
          resultText = `${state.battingTeam} won by ${Math.max(1, 10 - innStats.wickets)} wickets`;
        } else if (innStats.runs < matchRow.target - 1) {
          resultText = `${matchRow.team_a_code} won by ${matchRow.target - 1 - innStats.runs} runs`;
        }
        matchRow = this.db.updateMatchState(matchId, {
          status: 'completed',
          statusText: resultText,
        });
      }
    }

    const updatedMatch = this.db.getMatch(matchId);
    const summaries = this.db.getInningsSummaries(matchId, updatedMatch.current_round);
    const scoreboard = buildMatchScoreboard(updatedMatch, roundBalls, summaries);
    const compactSnap = buildCompactSnapshot(scoreboard);

    // Persist snapshot onto the ball row so replay clients get exact historical scoreboards!
    this.db.updateBallScoreboard(matchId, savedBall.seq, compactSnap);
    savedBall.scoreboard = compactSnap;

    // 1. Broadcast live ball immediately (target <20ms, never waiting for LLM!)
    this.hub.publish(matchId, {
      type: 'ball',
      ...savedBall,
      scoreboard: compactSnap,
      overCompleted,
      inningsEnded,
      matchCompleted,
    });

    // Wicket alert event (for bonus push notifications)
    if (savedBall.isWicket) {
      this.hub.publish(matchId, {
        type: 'wicket_alert',
        matchId,
        seq: savedBall.seq,
        title: `WICKET! ${savedBall.battingTeam} ${innStats.runs}/${innStats.wickets}`,
        body: savedBall.commentary,
        batsman: savedBall.dismissedBatsman || savedBall.batsman,
        bowler: savedBall.bowler,
        displayOver: savedBall.displayOver,
      });
    }

    // Broadcast updated leaderboard if predictions were scored
    if (scoredPredictions.length > 0) {
      const leaderboard = this.db.getLeaderboard(matchId);
      this.hub.publish(matchId, {
        type: 'prediction_scored',
        matchId,
        innings: completedInningsNumber || updatedMatch.current_innings,
        over: overNum,
        scored: scoredPredictions,
        leaderboard,
      });
    }

    // 2. Async non-blocking AI commentary enhancement (M6a)
    if (config.hasLlmKey) {
      setImmediate(async () => {
        try {
          const llmLine = await generateLlmCommentary(savedBall);
          if (llmLine) {
            this.db.updateBallCommentary(matchId, savedBall.seq, llmLine, 'llm');
            this.hub.publish(matchId, {
              type: 'commentary',
              matchId,
              seq: savedBall.seq,
              commentary: llmLine,
              commentarySource: 'llm',
            });
          }
        } catch {
          // Never interrupt live feed on AI failure
        }
      });
    }

    // 3. Async G2 Innings Summary with 3 highlights when an innings ends
    if (completedInningsNumber !== null) {
      const innSnapshot = { ...innStats };
      const roundNum = updatedMatch.current_round;
      setImmediate(async () => {
        try {
          const sum = await generateInningsSummary(innSnapshot, completedInningsNumber);
          const saved = this.db.saveInningsSummary({
            matchId,
            matchRound: roundNum,
            innings: completedInningsNumber,
            battingTeam: innSnapshot.battingTeam,
            totalRuns: innSnapshot.runs,
            wickets: innSnapshot.wickets,
            overs: innSnapshot.overs,
            runRate: innSnapshot.runRate,
            summaryText: sum.summaryText,
            highlights: sum.highlights,
            source: sum.source,
          });
          this.hub.publish(matchId, {
            type: 'innings_summary',
            matchId,
            summary: saved,
          });
        } catch (err) {
          console.error('[Simulator] innings summary error:', err.message);
        }
      });
    }

    // 4. Schedule seamless loop for always-live demo match after brief result pause
    if (matchCompleted && updatedMatch.auto_play && matchId === 'demo') {
      if (this.resetTimeouts.has(matchId)) {
        clearTimeout(this.resetTimeouts.get(matchId));
      }
      const tid = setTimeout(() => {
        this.resetTimeouts.delete(matchId);
        if (this.timers.has(matchId)) {
          this.resetMatchRound(matchId);
        }
      }, 6000);
      tid.unref?.();
      this.resetTimeouts.set(matchId, tid);
    }

    return { ball: savedBall, scoreboard, scoredPredictions };
  }

  resetMatchRound(matchId) {
    const matchRow = this.db.getMatch(matchId);
    if (!matchRow) throw new Error(`Match '${matchId}' not found`);
    const nextRound = matchRow.current_round + 1;
    const updated = this.db.updateMatchState(matchId, {
      status: 'live',
      currentRound: nextRound,
      currentInnings: 1,
      target: null,
      statusText: matchRow.toss,
    });
    this.roundState.delete(matchId);
    const scoreboard = this.getScoreboard(matchId);
    this.hub.publish(matchId, {
      type: 'match_reset',
      matchId,
      matchRound: nextRound,
      scoreboard,
    });
    return updated;
  }

  seedInitialBallsIfEmpty(matchId, count = 8) {
    const matchRow = this.db.getMatch(matchId);
    if (!matchRow || matchRow.last_seq > 0) return;
    for (let i = 0; i < count; i++) {
      this.stepBall(matchId);
    }
  }

  startAuto(matchId, intervalMs = config.demoBallIntervalMs) {
    if (this.timers.has(matchId)) return false;
    const matchRow = this.db.getMatch(matchId);
    if (!matchRow) return false;
    this.db.updateMatchState(matchId, { autoPlay: 1 });

    const safeInterval = Math.min(Math.max(500, intervalMs), 3000);
    const timer = setInterval(() => {
      if (this.stepping.has(matchId)) return;
      const current = this.db.getMatch(matchId);
      if (!current || current.status === 'completed') return;
      this.stepping.add(matchId);
      try {
        this.stepBall(matchId);
      } catch (err) {
        console.error(`[Simulator] error stepping ${matchId}:`, err.message);
      } finally {
        this.stepping.delete(matchId);
      }
    }, safeInterval);
    timer.unref?.();
    this.timers.set(matchId, timer);
    return true;
  }

  stopAuto(matchId) {
    const timer = this.timers.get(matchId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(matchId);
    }
    if (this.resetTimeouts.has(matchId)) {
      clearTimeout(this.resetTimeouts.get(matchId));
      this.resetTimeouts.delete(matchId);
    }
    const matchRow = this.db.getMatch(matchId);
    if (matchRow) {
      this.db.updateMatchState(matchId, { autoPlay: 0 });
    }
    return Boolean(timer);
  }

  isRunning(matchId) {
    return this.timers.has(matchId);
  }

  stopAll() {
    for (const matchId of Array.from(this.timers.keys())) {
      this.stopAuto(matchId);
    }
  }
}

module.exports = { MatchSimulator };
