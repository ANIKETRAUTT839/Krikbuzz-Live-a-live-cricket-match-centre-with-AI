'use strict';

const config = require('./config');

// Normalize obfuscated text (leetspeak, repeated symbols, spacing tricks) for moderation
function normalizeForModeration(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/[7]/g, 't')
    .replace(/[*_.\-~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const BANNED_WORD_PATTERNS = [
  { label: 'profanity', re: /\b(fuck|fucking|fucked|fucker|f[*_.\-@#]+ck|fck|fuk|motherfucker|mofo|shit|shitty|sh[*_.\-@#]+t|bullshit|bitch|b[*_.\-@#]+tch|btch|bastard|asshole|dickhead|cunt|c[*_.\-@#]+nt|whore|slut|retard|retarded|piss off|wtf)\b/i },
  { label: 'hate_speech', re: /\b(nigger|nigga|faggot|kike|chink|spic|raghead|paki|go back to your country|kill all)\b/i },
  { label: 'harassment_threat', re: /\b(kill yourself|kys|i will kill|i'll kill|murder you|rape|die in a fire|bomb the stadium|shoot you|idiot fan|stupid idiot|loser shut up)\b/i },
  { label: 'hinglish_abuse', re: /\b(madarchod|bhenchod|chutiya|bhosdike|harami|kamina|gandu|mc\b|bc\b|randi|saale kutte|kutte)\b/i },
  { label: 'scam_spam', re: /\b(free money|match fixed|fixed match|buy guaranteed tips|telegram\.me|t\.me\/|whatsapp me for betting|click here to win|crypto giveaway|send otp|guaranteed win tips)\b/i },
];

const COMPACT_BANNED = [
  { label: 'profanity', tokens: ['fuck', 'fck', 'motherfucker', 'bitch', 'asshole', 'bastard', 'dickhead', 'cunt', 'bullshit'] },
  { label: 'hinglish_abuse', tokens: ['madarchod', 'bhenchod', 'chutiya', 'bhosdike', 'gandu'] },
];

async function callLlm(systemPrompt, userPrompt, { temperature = 0.2, maxTokens = 220 } = {}) {
  if (!config.hasLlmKey) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.llm.timeoutMs);

  try {
    if (config.llm.geminiApiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.llm.geminiModel)}:generateContent?key=${encodeURIComponent(config.llm.geminiApiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    let endpoint = '';
    let apiKey = '';
    let model = '';
    if (config.llm.groqApiKey) {
      endpoint = 'https://api.groq.com/openai/v1/chat/completions';
      apiKey = config.llm.groqApiKey;
      model = config.llm.groqModel;
    } else if (config.llm.openrouterApiKey) {
      endpoint = 'https://openrouter.ai/api/v1/chat/completions';
      apiKey = config.llm.openrouterApiKey;
      model = config.llm.openrouterModel;
    } else if (config.llm.openaiApiKey) {
      endpoint = 'https://api.openai.com/v1/chat/completions';
      apiKey = config.llm.openaiApiKey;
      model = config.llm.openaiModel;
    }

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// Extract numeric tokens from an object or string for strict grounding checks
function collectFactNumbers(value, set = new Set()) {
  if (value === null || value === undefined) return set;
  if (typeof value === 'number' && Number.isFinite(value)) {
    set.add(String(value));
    set.add(value.toFixed(1));
    set.add(value.toFixed(2));
    set.add(String(Math.trunc(value)));
    if (Number.isInteger(value)) {
      set.add(`${value}.0`);
      set.add(`${value}.00`);
    }
    return set;
  }
  if (typeof value === 'string') {
    const matches = value.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) {
        set.add(m);
        const num = Number(m);
        if (Number.isFinite(num)) {
          set.add(String(num));
        }
      }
    }
    return set;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFactNumbers(item, set);
    return set;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) collectFactNumbers(v, set);
  }
  return set;
}

function verifyNumbersInFacts(text, facts) {
  if (!text || typeof text !== 'string') return false;
  const allowed = collectFactNumbers(facts);
  // Ignore ordinal tokens like "1st" / "2nd" innings identifiers or pure formatting numbers only if in allowed
  allowed.add('1');
  allowed.add('2');
  const found = text.match(/\d+(?:\.\d+)?/g) || [];
  for (const token of found) {
    const normalized = String(Number(token));
    if (!allowed.has(token) && !allowed.has(normalized)) {
      return false;
    }
  }
  return true;
}

// --- M6a: Ball Commentary ---
function generateGroundedCommentary(ball) {
  const { displayOver, bowler, batsman, runs, batterRuns, extraType, isWicket, wicketType, dismissedBatsman, isSix, isFour } = ball;

  if (isWicket) {
    const victim = dismissedBatsman || batsman;
    if (wicketType === 'bowled') {
      return `${displayOver} ${bowler} to ${batsman}, OUT! Castled! ${victim} is bowled off a sharp delivery.`;
    }
    if (wicketType === 'lbw') {
      return `${displayOver} ${bowler} to ${batsman}, OUT! LBW! ${victim} is trapped plumb in front.`;
    }
    if (wicketType === 'stumped') {
      return `${displayOver} ${bowler} to ${batsman}, OUT! Stumped! Lightning glovework removes ${victim}.`;
    }
    if (wicketType === 'run out') {
      return `${displayOver} ${bowler} to ${batsman}, OUT! Run out! Direct hit sends ${victim} back.`;
    }
    return `${displayOver} ${bowler} to ${batsman}, OUT! Caught! ${victim} departs after mistiming the shot.`;
  }

  if (extraType === 'wide') {
    return `${displayOver} ${bowler} to ${batsman}, WIDE (${runs} run${runs === 1 ? '' : 's'}). Drifted down the line, extra ball to come.`;
  }
  if (extraType === 'noball') {
    return `${displayOver} ${bowler} to ${batsman}, NO BALL! ${runs} total run${runs === 1 ? '' : 's'} (${batterRuns} off the bat), free hit energy!`;
  }
  if (extraType === 'bye') {
    return `${displayOver} ${bowler} to ${batsman}, ${runs} bye${runs === 1 ? '' : 's'}. Beats the bat and keeper for extra runs.`;
  }
  if (extraType === 'legbye') {
    return `${displayOver} ${bowler} to ${batsman}, ${runs} leg bye${runs === 1 ? '' : 's'}. Deflected off the pads as batters scamper through.`;
  }
  if (isSix) {
    return `${displayOver} ${bowler} to ${batsman}, SIX! Launched cleanly over the boundary for 6 runs!`;
  }
  if (isFour) {
    return `${displayOver} ${bowler} to ${batsman}, FOUR! Crisp timing sends it racing to the rope for 4 runs.`;
  }
  if (runs === 0) {
    return `${displayOver} ${bowler} to ${batsman}, no run. Tidy dot ball building pressure.`;
  }
  if (runs === 1) {
    return `${displayOver} ${bowler} to ${batsman}, 1 run. Worked into the gap to rotate the strike.`;
  }
  if (runs === 2) {
    return `${displayOver} ${bowler} to ${batsman}, 2 runs. Placed nicely into the deep for a brisk couple.`;
  }
  if (runs === 3) {
    return `${displayOver} ${bowler} to ${batsman}, 3 runs. Hard running between the wickets nets three.`;
  }
  return `${displayOver} ${bowler} to ${batsman}, ${runs} runs.`;
}

async function generateLlmCommentary(ball) {
  if (!config.hasLlmKey) return null;
  const ballFact = {
    over: ball.displayOver,
    batsman: ball.batsman,
    bowler: ball.bowler,
    runs: ball.runs,
    batterRuns: ball.batterRuns,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatsman: ball.dismissedBatsman,
    isFour: ball.isFour,
    isSix: ball.isSix,
  };
  const system = 'You are a crisp cricket commentator. Write exactly ONE exciting line of commentary (max 22 words) using ONLY the provided ball JSON. Never invent player stats, ball speed, shot direction, or numbers not in the JSON.';
  const text = await callLlm(system, JSON.stringify(ballFact), { temperature: 0.4, maxTokens: 60 });
  if (!text) return null;
  const oneLine = text.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
  if (!oneLine || oneLine.length > 220) return null;
  if (!verifyNumbersInFacts(oneLine, ballFact)) return null;
  return oneLine;
}

// --- M5: Chat Moderation ---
function checkDeterministicModeration(text) {
  const raw = String(text || '');
  const normalized = normalizeForModeration(raw);
  const compact = normalized.replace(/\s+/g, '');

  // Check link spam
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(xyz|ru|click|top|bet|win)\b)/i.test(raw)) {
    return { allowed: false, reason: 'Suspicious links or spam are not allowed in fan chat.', category: 'spam' };
  }

  // Repeated character flood / shouting spam
  if (raw.length > 25 && /(.)\1{9,}/.test(raw)) {
    return { allowed: false, reason: 'Message flagged as repetitive spam.', category: 'spam' };
  }

  for (const rule of BANNED_WORD_PATTERNS) {
    if (rule.re.test(raw) || rule.re.test(normalized)) {
      return {
        allowed: false,
        reason: `Message blocked by moderation (${rule.label.replace('_', ' ')}). Keep chat respectful.`,
        category: rule.label,
      };
    }
  }

  for (const group of COMPACT_BANNED) {
    for (const token of group.tokens) {
      if (compact.includes(token)) {
        return {
          allowed: false,
          reason: `Message blocked by moderation (${group.label}). Keep chat respectful.`,
          category: group.label,
        };
      }
    }
  }

  return { allowed: true, reason: null, category: null };
}

async function moderateChatMessage(text) {
  const det = checkDeterministicModeration(text);
  if (!det.allowed) {
    return { ...det, source: 'deterministic' };
  }

  if (config.hasLlmKey) {
    const system =
      'You are a strict live cricket fan chat moderator. Classify whether the user message contains abuse, hate speech, harassment, threats, explicit profanity (English or Hinglish), or scam/betting spam. Reply strictly with JSON: {"allow": true} or {"allow": false, "reason": "short reason"}. Friendly cricket banter and team cheering MUST be allowed.';
    const llmResp = await callLlm(system, JSON.stringify({ message: text }), { temperature: 0, maxTokens: 60 });
    if (llmResp) {
      try {
        const jsonMatch = llmResp.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed.allow === false) {
            return {
              allowed: false,
              reason: parsed.reason || 'Message blocked by AI moderation.',
              category: 'ai_moderation',
              source: 'llm',
            };
          }
        }
      } catch {
        // Ignore unparseable LLM moderation output, deterministic filter already ran
      }
    }
  }

  return { allowed: true, reason: null, category: null, source: config.hasLlmKey ? 'llm' : 'deterministic' };
}

// --- M6b: Grounded "Ask the match" Q&A ---
function buildMatchFacts(scoreboard) {
  const activeInn = scoreboard.innings[scoreboard.currentInnings] || scoreboard.innings[1];
  const inn1 = scoreboard.innings[1];
  const inn2 = scoreboard.innings[2];

  // Combined batter & bowler stats across both innings
  const allBatters = [...(inn1.battingStats || []), ...(inn2.battingStats || [])];
  const allBowlers = [...(inn1.bowlingStats || []), ...(inn2.bowlingStats || [])];
  const topScorerOverall = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const bestBowlerOverall = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;

  return {
    matchId: scoreboard.matchId,
    status: scoreboard.status,
    statusText: scoreboard.statusText,
    currentInnings: scoreboard.currentInnings,
    battingTeam: scoreboard.battingTeam,
    bowlingTeam: scoreboard.bowlingTeam,
    runs: scoreboard.runs,
    wickets: scoreboard.wickets,
    overs: scoreboard.overs,
    totalOvers: scoreboard.totalOvers,
    runRate: scoreboard.runRate,
    target: scoreboard.target,
    runsNeeded: scoreboard.runsNeeded,
    remainingBalls: scoreboard.remainingBalls,
    requiredRunRate: scoreboard.requiredRunRate,
    fours: activeInn.fours,
    sixes: activeInn.sixes,
    dotBalls: activeInn.dotBalls,
    extras: activeInn.extras,
    currentPartnership: scoreboard.currentPartnership,
    topScorer: topScorerOverall,
    activeInningsTopScorer: activeInn.topScorer,
    bestBowler: bestBowlerOverall,
    activeInningsBestBowler: activeInn.bestBowler,
    highestOver: activeInn.highestOver,
    lastBall: scoreboard.lastBall
      ? {
          seq: scoreboard.lastBall.seq,
          displayOver: scoreboard.lastBall.displayOver,
          batsman: scoreboard.lastBall.batsman,
          bowler: scoreboard.lastBall.bowler,
          runs: scoreboard.lastBall.runs,
          isWicket: scoreboard.lastBall.isWicket,
          wicketType: scoreboard.lastBall.wicketType,
          extraType: scoreboard.lastBall.extraType,
          commentary: scoreboard.lastBall.commentary,
        }
      : null,
    battingStats: allBatters.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      isOut: b.isOut,
      dismissal: b.dismissal,
    })),
    bowlingStats: allBowlers.map((b) => ({
      name: b.name,
      overs: b.overs,
      maidens: b.maidens,
      runs: b.runs,
      wickets: b.wickets,
      economy: b.economy,
      wides: b.wides,
      noballs: b.noballs,
    })),
    fallOfWickets: activeInn.fallOfWickets || [],
    overSummaries: (activeInn.overSummaries || []).slice(-10).map((o) => ({
      over: o.over,
      bowler: o.bowler,
      runs: o.runs,
      wickets: o.wickets,
      bucket: o.bucket,
      completed: o.completed,
    })),
    innings1: {
      battingTeam: inn1.battingTeam,
      runs: inn1.runs,
      wickets: inn1.wickets,
      overs: inn1.overs,
      runRate: inn1.runRate,
      fours: inn1.fours,
      sixes: inn1.sixes,
    },
    innings2: {
      battingTeam: inn2.battingTeam,
      runs: inn2.runs,
      wickets: inn2.wickets,
      overs: inn2.overs,
      runRate: inn2.runRate,
      fours: inn2.fours,
      sixes: inn2.sixes,
    },
    inningsSummaries: (scoreboard.inningsSummaries || []).map((s) => ({
      innings: s.innings,
      battingTeam: s.battingTeam,
      totalRuns: s.totalRuns,
      wickets: s.wickets,
      overs: s.overs,
      runRate: s.runRate,
      highlights: s.highlights,
    })),
  };
}

const UNANSWERABLE_PATTERNS = [
  /\b(who will win|predict|prediction|odds|win probability|likely to win|forecast|will .* score a century|will .* win|betting)\b/i,
  /\b(weather|rain|humidity|temperature|pitch report|dew|forecast|wind speed)\b/i,
  /\b(career|all[- ]time|test average|odi average|ipl salary|net worth|age|birthday|wife|height|jersey number|world cup history|previous match|head to head|last year|202[0-5]|19\d\d)\b/i,
  /\b(speed|kmph|km\/h|mph|ball speed|drs|hawkeye|ultraedge|snicko|pitch map|wagon wheel|umpire name|referee|ticket|capacity|attendance|prize money|sponsor|broadcast|channel)\b/i,
  /\b(capital of|recipe|president|prime minister|stock price|bitcoin|movie|song|poem|joke|write code|math problem)\b/i,
];

function answerDeterministic(question, facts) {
  const q = String(question || '').trim().toLowerCase();

  if (!q) {
    return {
      answer: 'Please ask a question about the live match, such as the current score, top scorer, best bowler, run rate, or boundaries.',
      refused: true,
    };
  }

  for (const re of UNANSWERABLE_PATTERNS) {
    if (re.test(q)) {
      return {
        answer:
          'I can only answer questions using the stored live match data (score, overs, run rate, batters, bowlers, boundaries, extras, wickets, partnerships, and over summaries). I cannot predict outcomes or provide stats outside this match.',
        refused: true,
      };
    }
  }

  const totalBallsBowled = facts.innings1.overs !== '0.0' || facts.innings2.overs !== '0.0' || Boolean(facts.lastBall);
  if (!totalBallsBowled) {
    return {
      answer: `No deliveries have been bowled yet in this match (${facts.battingTeam} 0/0 in 0.0 overs). Ask again once play begins!`,
      refused: false,
    };
  }

  // Specific player lookup
  const matchedBatter = facts.battingStats.find((b) => {
    const full = b.name.toLowerCase();
    const parts = full.split(' ');
    const last = parts[parts.length - 1];
    return q.includes(full) || (last.length >= 4 && q.includes(last));
  });
  const matchedBowler = facts.bowlingStats.find((b) => {
    const full = b.name.toLowerCase();
    const parts = full.split(' ');
    const last = parts[parts.length - 1];
    return q.includes(full) || (last.length >= 4 && q.includes(last));
  });

  if (matchedBatter && /(how many|score|runs|stats|doing|batting|fours|sixes|strike rate|out|dismiss)/i.test(q) && !/top scorer|highest scorer|most runs/.test(q)) {
    return {
      answer: `${matchedBatter.name} has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate}) — ${matchedBatter.dismissal}.`,
      refused: false,
    };
  }

  if (matchedBowler && /(wicket|bowl|economy|figures|conced|stats|overs)/i.test(q) && !/best bowler|most wickets/.test(q)) {
    return {
      answer: `${matchedBowler.name} has bowled ${matchedBowler.overs} overs for ${matchedBowler.runs} runs and ${matchedBowler.wickets} wicket${matchedBowler.wickets === 1 ? '' : 's'} (Econ ${matchedBowler.economy}, ${matchedBowler.maidens} maidens).`,
      refused: false,
    };
  }

  // Top scorer
  if (/(top scorer|highest scorer|most runs|leading run|best batter|best batsman|orange cap|who scored the most|who has the most runs)/i.test(q)) {
    const t = facts.topScorer;
    if (!t) return { answer: 'No batting figures are available yet.', refused: true };
    return {
      answer: `The top scorer is ${t.name} with ${t.runs} runs off ${t.balls} balls (${t.fours} fours, ${t.sixes} sixes, SR ${t.strikeRate}, ${t.dismissal}).`,
      refused: false,
    };
  }

  // Best bowler / most wickets
  if (/(best bowler|most wickets|highest wicket|leading wicket|top bowler|purple cap|who took the most)/i.test(q)) {
    const b = facts.bestBowler;
    if (!b) return { answer: 'No bowling figures are available yet.', refused: true };
    return {
      answer: `The leading bowler is ${b.name} with ${b.wickets} wicket${b.wickets === 1 ? '' : 's'} for ${b.runs} runs in ${b.overs} overs (Econ ${b.economy}).`,
      refused: false,
    };
  }

  // Target / required rate / chase
  if (/(target|need|required|rrr|chase|how many more)/i.test(q)) {
    if (facts.target === null) {
      return {
        answer: `The first innings is still in progress (${facts.battingTeam} ${facts.runs}/${facts.wickets} in ${facts.overs} overs), so no target has been set yet.`,
        refused: false,
      };
    }
    return {
      answer: `The target is ${facts.target}. ${facts.battingTeam} need ${facts.runsNeeded} more runs from ${facts.remainingBalls} balls (RRR ${facts.requiredRunRate}).`,
      refused: false,
    };
  }

  // Run rate
  if (/(run rate|crr|scoring rate)/i.test(q)) {
    let ans = `Current run rate is ${facts.runRate} (${facts.battingTeam} ${facts.runs}/${facts.wickets} in ${facts.overs} overs).`;
    if (facts.target !== null && facts.remainingBalls > 0) {
      ans += ` Required run rate is ${facts.requiredRunRate}.`;
    }
    return { answer: ans, refused: false };
  }

  // Sixes / fours / boundaries
  if (/(sixes|six\b|6s|fours|four\b|4s|boundar)/i.test(q)) {
    const totalBoundaries = facts.fours + facts.sixes;
    return {
      answer: `In innings ${facts.currentInnings}, ${facts.battingTeam} have hit ${facts.fours} four${facts.fours === 1 ? '' : 's'} and ${facts.sixes} six${facts.sixes === 1 ? '' : 'es'} (${totalBoundaries} boundaries total).`,
      refused: false,
    };
  }

  // Extras
  if (/(extra|wide|no[- ]?ball|bye|leg[- ]?bye)/i.test(q)) {
    const e = facts.extras;
    return {
      answer: `Total extras in innings ${facts.currentInnings}: ${e.total} (wides: ${e.wide}, no-balls: ${e.noball}, byes: ${e.bye}, leg-byes: ${e.legbye}).`,
      refused: false,
    };
  }

  // Dot balls
  if (/(dot ball|dots)/i.test(q)) {
    return {
      answer: `There have been ${facts.dotBalls} dot balls bowled in innings ${facts.currentInnings}.`,
      refused: false,
    };
  }

  // Wickets / dismissals / fall of wickets
  if (/(who got out|fall of wicket|dismissed|wickets fallen|how many wickets|wickets)/i.test(q)) {
    if (facts.fallOfWickets.length === 0) {
      return {
        answer: `No wickets have fallen yet in innings ${facts.currentInnings} (${facts.battingTeam} ${facts.runs}/0 in ${facts.overs} overs).`,
        refused: false,
      };
    }
    const list = facts.fallOfWickets
      .map((w) => `${w.batsman} (${w.wicketType} b ${w.bowler}, ${w.runs}/${w.wicketNumber} at ${w.over})`)
      .join('; ');
    return {
      answer: `${facts.wickets} wicket${facts.wickets === 1 ? '' : 's'} have fallen in innings ${facts.currentInnings}: ${list}.`,
      refused: false,
    };
  }

  // Last ball / latest delivery
  if (/(last ball|latest ball|previous ball|what just happened|recent ball)/i.test(q)) {
    if (!facts.lastBall) return { answer: 'No balls recorded yet.', refused: true };
    return {
      answer: `Last ball (${facts.lastBall.displayOver}, seq #${facts.lastBall.seq}): ${facts.lastBall.commentary}`,
      refused: false,
    };
  }

  // Last over / highest over
  if (/(highest over|biggest over|most expensive over)/i.test(q)) {
    const h = facts.highestOver;
    if (!h) return { answer: 'No overs recorded yet.', refused: true };
    return {
      answer: `The highest-scoring over in innings ${facts.currentInnings} is over ${h.over} (${h.bowler}): ${h.runs} runs and ${h.wickets} wicket${h.wickets === 1 ? '' : 's'}.`,
      refused: false,
    };
  }

  if (/(last over|previous over|recent over|this over)/i.test(q)) {
    const last = facts.overSummaries[facts.overSummaries.length - 1];
    if (!last) return { answer: 'No overs recorded yet.', refused: true };
    return {
      answer: `Over ${last.over} (${last.bowler}): ${last.runs} runs, ${last.wickets} wicket${last.wickets === 1 ? '' : 's'} (bucket ${last.bucket}).`,
      refused: false,
    };
  }

  // Partnership
  if (/(partnership|crease|batting now|on strike|current batter)/i.test(q)) {
    const p = facts.currentPartnership;
    const names = p.players && p.players.length ? p.players.join(' and ') : 'Current batters';
    return {
      answer: `${names} have added ${p.runs} runs off ${p.balls} balls in the current partnership.`,
      refused: false,
    };
  }

  // Summary / highlights
  if (/(summary|highlight|recap|overview)/i.test(q)) {
    if (facts.inningsSummaries.length > 0) {
      const latest = facts.inningsSummaries[facts.inningsSummaries.length - 1];
      return {
        answer: `Innings ${latest.innings} (${latest.battingTeam} ${latest.totalRuns}/${latest.wickets} in ${latest.overs}): ${latest.highlights.join(' | ')}`,
        refused: false,
      };
    }
    const topStr = facts.topScorer ? ` Top scorer: ${facts.topScorer.name} (${facts.topScorer.runs} off ${facts.topScorer.balls}).` : '';
    const bowlStr = facts.bestBowler ? ` Best bowler: ${facts.bestBowler.name} (${facts.bestBowler.wickets}/${facts.bestBowler.runs}).` : '';
    return {
      answer: `${facts.battingTeam} are ${facts.runs}/${facts.wickets} in ${facts.overs} overs (RR ${facts.runRate}).${topStr}${bowlStr}`,
      refused: false,
    };
  }

  // Current score / status
  if (/(score|status|overs|winning|match update|what is happening|how is the match|total runs|runs)/i.test(q)) {
    let ans = `${facts.battingTeam}: ${facts.runs}/${facts.wickets} in ${facts.overs}/${facts.totalOvers} overs (RR ${facts.runRate}).`;
    if (facts.currentInnings === 2 && facts.innings1.battingTeam) {
      ans += ` ${facts.innings1.battingTeam} scored ${facts.innings1.runs}/${facts.innings1.wickets} in ${facts.innings1.overs}. ${facts.statusText}.`;
    }
    return { answer: ans, refused: false };
  }

  // Fallback: safely refuse questions we can't confidently match to stored data
  return {
    answer:
      `I don't have enough stored match data to answer that reliably. I can answer questions about the current score (${facts.battingTeam} ${facts.runs}/${facts.wickets}), top scorer, best bowler, run rate, target, boundaries, extras, wickets, partnerships, and player stats from this match.`,
    refused: true,
  };
}

async function answerMatchQuestion(question, scoreboard) {
  const facts = buildMatchFacts(scoreboard);
  const det = answerDeterministic(question, facts);

  // Never let an LLM override a clear unanswerable refusal
  if (det.refused && UNANSWERABLE_PATTERNS.some((re) => re.test(String(question || '')))) {
    return {
      answer: det.answer,
      grounded: true,
      refused: true,
      source: 'guardrail',
      factsUsed: {
        battingTeam: facts.battingTeam,
        score: `${facts.runs}/${facts.wickets}`,
        overs: facts.overs,
      },
    };
  }

  if (config.hasLlmKey && !det.refused) {
    const system = [
      'You are Krikbuzz Match AI.',
      'Answer the user question using ONLY the exact names, stats, and numbers present in FACTS JSON.',
      'Rules:',
      '1. NEVER invent, guess, round differently, or estimate any number.',
      '2. If the question cannot be answered strictly from FACTS JSON, reply with exactly: REFUSE',
      '3. Keep the answer concise (1-2 sentences).',
    ].join('\n');
    const llmAnswer = await callLlm(
      system,
      `FACTS:\n${JSON.stringify(facts)}\n\nQUESTION: ${question}`,
      { temperature: 0.1, maxTokens: 120 }
    );
    if (llmAnswer && llmAnswer.trim().toUpperCase() !== 'REFUSE') {
      const cleaned = llmAnswer.replace(/\s+/g, ' ').trim();
      if (verifyNumbersInFacts(cleaned, facts)) {
        return {
          answer: cleaned,
          grounded: true,
          refused: false,
          source: 'llm',
          factsUsed: {
            battingTeam: facts.battingTeam,
            score: `${facts.runs}/${facts.wickets}`,
            overs: facts.overs,
          },
        };
      }
      // Numeric guardrail caught an ungrounded number — fall back to deterministic verified answer!
    }
  }

  return {
    answer: det.answer,
    grounded: true,
    refused: det.refused,
    source: 'grounded',
    factsUsed: {
      battingTeam: facts.battingTeam,
      score: `${facts.runs}/${facts.wickets}`,
      overs: facts.overs,
    },
  };
}

// --- G2: Innings Summary with 3 highlights ---
async function generateInningsSummary(innStats, inningsNum) {
  const highlights = [];
  if (innStats.topScorer) {
    highlights.push(
      `${innStats.topScorer.name} led the charge with ${innStats.topScorer.runs} off ${innStats.topScorer.balls} balls (${innStats.topScorer.fours} fours, ${innStats.topScorer.sixes} sixes).`
    );
  } else {
    highlights.push(`${innStats.battingTeam} finished at ${innStats.runs}/${innStats.wickets} in ${innStats.overs} overs.`);
  }

  if (innStats.bestBowler) {
    highlights.push(
      `${innStats.bestBowler.name} topped the bowling chart with ${innStats.bestBowler.wickets} wicket${innStats.bestBowler.wickets === 1 ? '' : 's'} for ${innStats.bestBowler.runs} runs in ${innStats.bestBowler.overs} overs.`
    );
  } else {
    highlights.push(`Scoring rate stood at ${innStats.runRate} runs per over with ${innStats.fours} fours and ${innStats.sixes} sixes.`);
  }

  if (innStats.highestOver) {
    highlights.push(
      `Turning point: Over ${innStats.highestOver.over} (bowled by ${innStats.highestOver.bowler}) yielded ${innStats.highestOver.runs} runs and ${innStats.highestOver.wickets} wicket${innStats.highestOver.wickets === 1 ? '' : 's'}.`
    );
  } else {
    highlights.push(`Extras accounted for ${innStats.extras.total} runs alongside ${innStats.dotBalls} dot balls.`);
  }

  const summaryText = `${innStats.battingTeam} posted ${innStats.runs}/${innStats.wickets} in ${innStats.overs} overs (RR ${innStats.runRate}).`;

  if (config.hasLlmKey) {
    const facts = {
      innings: inningsNum,
      battingTeam: innStats.battingTeam,
      runs: innStats.runs,
      wickets: innStats.wickets,
      overs: innStats.overs,
      runRate: innStats.runRate,
      fours: innStats.fours,
      sixes: innStats.sixes,
      topScorer: innStats.topScorer,
      bestBowler: innStats.bestBowler,
      highestOver: innStats.highestOver,
      extras: innStats.extras.total,
    };
    const system =
      'Write a crisp cricket innings recap as JSON {"summary": "...", "highlights": ["...", "...", "..."]} with exactly 3 highlights using ONLY numbers and names in the input JSON.';
    const raw = await callLlm(system, JSON.stringify(facts), { temperature: 0.3, maxTokens: 200 });
    if (raw) {
      try {
        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (
            typeof parsed.summary === 'string' &&
            Array.isArray(parsed.highlights) &&
            parsed.highlights.length === 3 &&
            verifyNumbersInFacts(parsed.summary + ' ' + parsed.highlights.join(' '), facts)
          ) {
            return {
              summaryText: parsed.summary,
              highlights: parsed.highlights,
              source: 'llm',
            };
          }
        }
      } catch {
        // Fallback to grounded summary
      }
    }
  }

  return {
    summaryText,
    highlights: highlights.slice(0, 3),
    source: 'grounded',
  };
}

module.exports = {
  generateGroundedCommentary,
  generateLlmCommentary,
  checkDeterministicModeration,
  moderateChatMessage,
  answerMatchQuestion,
  generateInningsSummary,
  verifyNumbersInFacts,
};
