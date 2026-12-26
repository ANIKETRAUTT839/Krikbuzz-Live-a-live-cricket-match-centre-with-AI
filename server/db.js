'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');
const { hashPassword } = require('./auth');
const { MATCH_PRESETS } = require('./teams');
const { scorePrediction } = require('./scoreboard');

function createDatabase(dbPath = config.dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      short_title TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_a_code TEXT NOT NULL,
      team_a_color TEXT NOT NULL,
      team_b TEXT NOT NULL,
      team_b_code TEXT NOT NULL,
      team_b_color TEXT NOT NULL,
      venue TEXT NOT NULL,
      format TEXT NOT NULL,
      total_overs INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'live',
      current_round INTEGER NOT NULL DEFAULT 1,
      current_innings INTEGER NOT NULL DEFAULT 1,
      target INTEGER,
      toss TEXT NOT NULL,
      status_text TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      auto_play INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      match_round INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      display_over TEXT NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      batsman TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs INTEGER NOT NULL,
      batter_runs INTEGER NOT NULL,
      extras INTEGER NOT NULL,
      extra_type TEXT,
      is_legal INTEGER NOT NULL,
      is_wicket INTEGER NOT NULL,
      wicket_type TEXT,
      dismissed_batsman TEXT,
      is_four INTEGER NOT NULL,
      is_six INTEGER NOT NULL,
      commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL DEFAULT 'grounded',
      scoreboard_json TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (match_id, seq),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_round_innings ON balls(match_id, match_round, innings, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      match_round INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points INTEGER,
      outcome TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored')),
      created_at TEXT NOT NULL,
      scored_at TEXT,
      UNIQUE (match_id, match_round, user_id, innings, over_num),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions(match_id, match_round, innings, over_num, status);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_created ON chat_messages(match_id, created_at);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      match_round INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      total_runs INTEGER NOT NULL,
      wickets INTEGER NOT NULL,
      overs TEXT NOT NULL,
      run_rate REAL NOT NULL,
      summary_text TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'grounded',
      created_at TEXT NOT NULL,
      UNIQUE (match_id, match_round, innings),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT,
      endpoint TEXT NOT NULL UNIQUE,
      keys_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  function mapBallRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      seq: row.seq,
      matchRound: row.match_round,
      innings: row.innings,
      over: row.over_num,
      overNumber: row.over_num,
      ballInOver: row.ball_in_over,
      displayOver: row.display_over,
      battingTeam: row.batting_team,
      bowlingTeam: row.bowling_team,
      batsman: row.batsman,
      nonStriker: row.non_striker,
      bowler: row.bowler,
      runs: row.runs,
      batterRuns: row.batter_runs,
      extras: row.extras,
      extraType: row.extra_type || null,
      isLegal: Boolean(row.is_legal),
      isWicket: Boolean(row.is_wicket),
      wicketType: row.wicket_type || null,
      dismissedBatsman: row.dismissed_batsman || null,
      isFour: Boolean(row.is_four),
      isSix: Boolean(row.is_six),
      commentary: row.commentary,
      commentarySource: row.commentary_source || 'grounded',
      scoreboard: row.scoreboard_json ? JSON.parse(row.scoreboard_json) : null,
      createdAt: row.created_at,
    };
  }

  function mapSummaryRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      matchRound: row.match_round,
      innings: row.innings,
      battingTeam: row.batting_team,
      totalRuns: row.total_runs,
      wickets: row.wickets,
      overs: row.overs,
      runRate: row.run_rate,
      summaryText: row.summary_text,
      highlights: JSON.parse(row.highlights_json || '[]'),
      source: row.source,
      createdAt: row.created_at,
    };
  }

  function mapPredictionRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      matchId: row.match_id,
      matchRound: row.match_round,
      userId: row.user_id,
      innings: row.innings,
      over: row.over_num,
      bucket: row.bucket,
      actualRuns: row.actual_runs,
      actualBucket: row.actual_bucket,
      points: row.points,
      outcome: row.outcome,
      status: row.status,
      createdAt: row.created_at,
      scoredAt: row.scored_at,
    };
  }

  function seed() {
    const now = new Date().toISOString();

    // Seed admin user (never overwrites existing password if already created)
    const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(config.adminEmail);
    if (!existingAdmin) {
      db.prepare(`
        INSERT INTO users (id, email, password_hash, name, role, created_at)
        VALUES (?, ?, ?, ?, 'admin', ?)
      `).run(crypto.randomUUID(), config.adminEmail, hashPassword(config.adminPassword), config.adminName, now);
    }

    // Seed matches
    for (const preset of Object.values(MATCH_PRESETS)) {
      const existingMatch = db.prepare('SELECT id FROM matches WHERE id = ?').get(preset.id);
      if (!existingMatch) {
        db.prepare(`
          INSERT INTO matches (
            id, title, short_title, team_a, team_a_code, team_a_color,
            team_b, team_b_code, team_b_color, venue, format, total_overs,
            status, current_round, current_innings, target, toss, status_text,
            last_seq, auto_play, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', 1, 1, NULL, ?, ?, 0, ?, ?)
        `).run(
          preset.id,
          preset.title,
          preset.shortTitle,
          preset.teamA,
          preset.teamACode,
          preset.teamAColor,
          preset.teamB,
          preset.teamBCode,
          preset.teamBColor,
          preset.venue,
          preset.format,
          config.demoOversPerInnings,
          preset.toss,
          preset.toss,
          preset.id === 'demo' ? 1 : 0,
          now
        );
      }
    }
  }

  seed();

  return {
    raw: db,

    close() {
      db.close();
    },

    // --- Users ---
    createUser({ email, password, name, role = 'fan' }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const normalizedEmail = String(email).trim().toLowerCase();
      const passwordHash = hashPassword(password);
      db.prepare(`
        INSERT INTO users (id, email, password_hash, name, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, normalizedEmail, passwordHash, String(name).trim(), role, now);
      return this.getUserById(id);
    },

    getUserByEmail(email) {
      return db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase()) || null;
    },

    getUserById(id) {
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
    },

    // --- Matches ---
    listMatches() {
      return db.prepare('SELECT * FROM matches ORDER BY CASE WHEN id = \'demo\' THEN 0 ELSE 1 END, id ASC').all();
    },

    getMatch(matchId) {
      return db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) || null;
    },

    updateMatchState(matchId, fields) {
      const allowed = {
        status: 'status',
        currentRound: 'current_round',
        currentInnings: 'current_innings',
        target: 'target',
        toss: 'toss',
        statusText: 'status_text',
        lastSeq: 'last_seq',
        autoPlay: 'auto_play',
      };
      const sets = [];
      const values = [];
      for (const [key, col] of Object.entries(allowed)) {
        if (fields[key] !== undefined) {
          sets.push(`${col} = ?`);
          values.push(fields[key]);
        }
      }
      sets.push('updated_at = ?');
      values.push(new Date().toISOString());
      values.push(matchId);
      db.prepare(`UPDATE matches SET ${sets.join(', ')} WHERE id = ?`).run(...values);
      return this.getMatch(matchId);
    },

    // --- Balls ---
    insertBall(ball) {
      const now = ball.createdAt || new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        const matchRow = db.prepare('SELECT last_seq FROM matches WHERE id = ?').get(ball.matchId);
        if (!matchRow) throw new Error(`Match ${ball.matchId} not found`);
        const nextSeq = matchRow.last_seq + 1;

        db.prepare(`
          INSERT INTO balls (
            match_id, seq, match_round, innings, over_num, ball_in_over, display_over,
            batting_team, bowling_team, batsman, non_striker, bowler,
            runs, batter_runs, extras, extra_type, is_legal, is_wicket,
            wicket_type, dismissed_batsman, is_four, is_six,
            commentary, commentary_source, scoreboard_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          ball.matchId,
          nextSeq,
          ball.matchRound,
          ball.innings,
          ball.over,
          ball.ballInOver,
          ball.displayOver,
          ball.battingTeam,
          ball.bowlingTeam,
          ball.batsman,
          ball.nonStriker,
          ball.bowler,
          ball.runs,
          ball.batterRuns,
          ball.extras,
          ball.extraType || null,
          ball.isLegal ? 1 : 0,
          ball.isWicket ? 1 : 0,
          ball.wicketType || null,
          ball.dismissedBatsman || null,
          ball.isFour ? 1 : 0,
          ball.isSix ? 1 : 0,
          ball.commentary,
          ball.commentarySource || 'grounded',
          ball.scoreboard ? JSON.stringify(ball.scoreboard) : null,
          now
        );

        db.prepare('UPDATE matches SET last_seq = ?, updated_at = ? WHERE id = ?').run(nextSeq, now, ball.matchId);
        db.exec('COMMIT');

        const inserted = db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq = ?').get(ball.matchId, nextSeq);
        return mapBallRow(inserted);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    updateBallScoreboard(matchId, seq, snapshot) {
      db.prepare('UPDATE balls SET scoreboard_json = ? WHERE match_id = ? AND seq = ?').run(
        JSON.stringify(snapshot),
        matchId,
        seq
      );
    },

    updateBallCommentary(matchId, seq, commentary, source = 'llm') {
      db.prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?').run(
        commentary,
        source,
        matchId,
        seq
      );
    },

    getBallsSince(matchId, sinceSeq = 0, limit = null) {
      const safeSince = Math.max(0, Number.isFinite(Number(sinceSeq)) ? Math.floor(Number(sinceSeq)) : 0);
      if (limit && Number(limit) > 0) {
        const rows = db.prepare(
          'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
        ).all(matchId, safeSince, Math.floor(Number(limit)));
        return rows.map(mapBallRow);
      }
      const rows = db.prepare(
        'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC'
      ).all(matchId, safeSince);
      return rows.map(mapBallRow);
    },

    getRoundBalls(matchId, matchRound) {
      const rows = db.prepare(
        'SELECT * FROM balls WHERE match_id = ? AND match_round = ? ORDER BY seq ASC'
      ).all(matchId, matchRound);
      return rows.map(mapBallRow);
    },

    getOverRuns(matchId, matchRound, innings, overNum) {
      const row = db.prepare(
        'SELECT COALESCE(SUM(runs), 0) AS total_runs FROM balls WHERE match_id = ? AND match_round = ? AND innings = ? AND over_num = ?'
      ).get(matchId, matchRound, innings, overNum);
      return Number(row?.total_runs || 0);
    },

    // --- Predictions ---
    createPrediction({ matchId, matchRound, userId, innings, over, bucket }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO predictions (id, match_id, match_round, user_id, innings, over_num, bucket, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(id, matchId, matchRound, userId, innings, over, bucket, now);
      return mapPredictionRow(db.prepare('SELECT * FROM predictions WHERE id = ?').get(id));
    },

    getUserPredictions(matchId, userId, matchRound = null) {
      if (matchRound !== null) {
        return db
          .prepare('SELECT * FROM predictions WHERE match_id = ? AND user_id = ? AND match_round = ? ORDER BY innings DESC, over_num DESC')
          .all(matchId, userId, matchRound)
          .map(mapPredictionRow);
      }
      return db
        .prepare('SELECT * FROM predictions WHERE match_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(matchId, userId)
        .map(mapPredictionRow);
    },

    getPredictionDistribution(matchId, matchRound, innings, overNum) {
      const rows = db.prepare(`
        SELECT bucket, COUNT(*) AS count
        FROM predictions
        WHERE match_id = ? AND match_round = ? AND innings = ? AND over_num = ?
        GROUP BY bucket
      `).all(matchId, matchRound, innings, overNum);
      const dist = { '0-5': 0, '6-10': 0, '11+': 0, total: 0 };
      for (const r of rows) {
        dist[r.bucket] = Number(r.count);
        dist.total += Number(r.count);
      }
      return dist;
    },

    scoreOverPredictions(matchId, matchRound, innings, overNum, actualRuns) {
      const now = new Date().toISOString();
      const scored = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        const pending = db.prepare(`
          SELECT * FROM predictions
          WHERE match_id = ? AND match_round = ? AND innings = ? AND over_num = ? AND status = 'pending'
        `).all(matchId, matchRound, innings, overNum);

        const updateStmt = db.prepare(`
          UPDATE predictions
          SET actual_runs = ?, actual_bucket = ?, points = ?, outcome = ?, status = 'scored', scored_at = ?
          WHERE id = ? AND status = 'pending'
        `);

        for (const p of pending) {
          const result = scorePrediction(p.bucket, actualRuns);
          updateStmt.run(actualRuns, result.actualBucket, result.points, result.outcome, now, p.id);
          scored.push({
            id: p.id,
            userId: p.user_id,
            innings,
            over: overNum,
            bucket: p.bucket,
            actualRuns,
            actualBucket: result.actualBucket,
            points: result.points,
            outcome: result.outcome,
          });
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return scored;
    },

    getLeaderboard(matchId) {
      const rows = db.prepare(`
        SELECT
          u.id AS user_id,
          u.name AS name,
          COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points ELSE 0 END), 0) AS points,
          SUM(CASE WHEN p.outcome = 'exact' THEN 1 ELSE 0 END) AS exact_hits,
          SUM(CASE WHEN p.outcome = 'adjacent' THEN 1 ELSE 0 END) AS adjacent_hits,
          SUM(CASE WHEN p.status = 'scored' THEN 1 ELSE 0 END) AS total_scored,
          COUNT(p.id) AS total_predictions
        FROM predictions p
        JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ?
        GROUP BY u.id, u.name
        ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
      `).all(matchId);

      return rows.map((r, idx) => {
        const totalScored = Number(r.total_scored || 0);
        const exactHits = Number(r.exact_hits || 0);
        return {
          rank: idx + 1,
          userId: r.user_id,
          name: r.name,
          points: Number(r.points || 0),
          exactHits,
          adjacentHits: Number(r.adjacent_hits || 0),
          totalScored,
          totalPredictions: Number(r.total_predictions || 0),
          accuracy: totalScored > 0 ? Math.round((exactHits / totalScored) * 100) : 0,
        };
      });
    },

    // --- Chat ---
    insertChatMessage({ matchId, userId, userName, userRole, text }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, matchId, userId, userName, userRole, text, now);
      return {
        id,
        matchId,
        userId,
        userName,
        userRole,
        text,
        createdAt: now,
      };
    },

    getRecentChatMessages(matchId, limit = 50) {
      const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
      const rows = db.prepare(`
        SELECT * FROM chat_messages
        WHERE match_id = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `).all(matchId, safeLimit);
      return rows.reverse().map((r) => ({
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        userName: r.user_name,
        userRole: r.user_role,
        text: r.text,
        createdAt: r.created_at,
      }));
    },

    // --- Innings Summaries (G2) ---
    saveInningsSummary({ matchId, matchRound, innings, battingTeam, totalRuns, wickets, overs, runRate, summaryText, highlights, source }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT OR REPLACE INTO innings_summaries (
          id, match_id, match_round, innings, batting_team, total_runs, wickets, overs, run_rate,
          summary_text, highlights_json, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        matchId,
        matchRound,
        innings,
        battingTeam,
        totalRuns,
        wickets,
        overs,
        runRate,
        summaryText,
        JSON.stringify(highlights),
        source || 'grounded',
        now
      );
      return mapSummaryRow(
        db.prepare('SELECT * FROM innings_summaries WHERE match_id = ? AND match_round = ? AND innings = ?')
          .get(matchId, matchRound, innings)
      );
    },

    getInningsSummaries(matchId, matchRound = null) {
      if (matchRound !== null) {
        return db
          .prepare('SELECT * FROM innings_summaries WHERE match_id = ? AND match_round = ? ORDER BY innings ASC')
          .all(matchId, matchRound)
          .map(mapSummaryRow);
      }
      return db
        .prepare('SELECT * FROM innings_summaries WHERE match_id = ? ORDER BY match_round DESC, innings ASC LIMIT 10')
        .all(matchId)
        .map(mapSummaryRow);
    },

    // --- Push subscriptions (Bonus) ---
    savePushSubscription({ matchId, userId, endpoint, keys }) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT OR REPLACE INTO push_subscriptions (id, match_id, user_id, endpoint, keys_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, matchId, userId || null, endpoint, JSON.stringify(keys || {}), now);
      return { id, matchId, endpoint, createdAt: now };
    },
  };
}

module.exports = { createDatabase };
