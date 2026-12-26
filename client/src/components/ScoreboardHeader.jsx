import { Users, Bell, BellOff, Wifi, WifiOff, RefreshCw, MapPin, ShieldCheck, LogOut, User } from 'lucide-react';

function chipClass(label) {
  if (label === 'W') return 'ball-chip wicket';
  if (label === '6') return 'ball-chip six';
  if (label === '4') return 'ball-chip four';
  if (/[WdNbLbB]/.test(label)) return 'ball-chip extra';
  if (label === '0') return 'ball-chip dot';
  return 'ball-chip run';
}

function ballToChip(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.batterRuns > 0 ? `${ball.runs}Nb` : 'Nb';
  if (ball.extraType === 'legbye') return `${ball.runs}Lb`;
  if (ball.extraType === 'bye') return `${ball.runs}B`;
  return String(ball.runs);
}

function RunRateSparkline({ overSummaries }) {
  if (!overSummaries || overSummaries.length < 2) return null;
  const maxRuns = Math.max(12, ...overSummaries.map((o) => o.runs));
  const w = 110;
  const h = 30;
  const pts = overSummaries.map((o, i) => {
    const x = (i / Math.max(1, overSummaries.length - 1)) * (w - 6) + 3;
    const y = h - 4 - (o.runs / maxRuns) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg className="sparkline" viewBox={`0 0 ${w} ${h}`} aria-label="Over run trend sparkline" role="img">
      <polyline
        fill="none"
        stroke="#00d084"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts.join(' ')}
      />
    </svg>
  );
}

export default function ScoreboardHeader({
  matches,
  activeMatchId,
  onSelectMatch,
  match,
  scoreboard,
  connStatus,
  viewers,
  flashType,
  alertsEnabled,
  onToggleAlerts,
  user,
  onOpenAuth,
  onLogout,
  isOffline,
}) {
  const statusLabel =
    connStatus === 'live'
      ? 'Live'
      : connStatus === 'syncing'
        ? 'Syncing'
        : isOffline
          ? 'Offline'
          : 'Reconnecting';

  const activeInn = scoreboard?.innings?.[scoreboard?.currentInnings || 1];
  const prevInn = scoreboard?.currentInnings === 2 ? scoreboard?.innings?.[1] : null;
  const overBalls = scoreboard?.currentOverBalls || [];

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <img src="/icon.svg" alt="" className="brand-icon" width="32" height="32" />
          <div>
            <div className="brand-title">
              Krikbuzz Live
              <span className="brand-live-tag">LIVE</span>
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <span
            className={`status-pill ${connStatus === 'live' ? 'live' : connStatus === 'syncing' ? 'syncing' : 'offline'}`}
            role="status"
            aria-live="polite"
          >
            {connStatus === 'live' ? (
              <Wifi size={12} aria-hidden="true" />
            ) : connStatus === 'syncing' ? (
              <RefreshCw size={12} aria-hidden="true" />
            ) : (
              <WifiOff size={12} aria-hidden="true" />
            )}
            <span className="status-dot" aria-hidden="true" />
            {statusLabel}
          </span>

          <button
            type="button"
            className={`btn btn-icon ${alertsEnabled ? 'btn-active' : ''}`}
            onClick={onToggleAlerts}
            title={alertsEnabled ? 'Wicket alerts enabled' : 'Enable wicket push notifications'}
            aria-label={alertsEnabled ? 'Disable wicket push notifications' : 'Enable wicket push notifications'}
            aria-pressed={alertsEnabled}
          >
            {alertsEnabled ? <Bell size={16} /> : <BellOff size={16} />}
          </button>

          {user ? (
            <div className="flex-row">
              <span className="badge badge-emerald" title={`${user.email} (${user.role})`}>
                {user.role === 'admin' ? <ShieldCheck size={12} /> : <User size={12} />}
                {user.name.split(' ')[0]}
              </span>
              <button
                type="button"
                className="btn btn-icon"
                onClick={onLogout}
                title="Log out"
                aria-label="Log out"
              >
                <LogOut size={15} />
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={onOpenAuth}>
              Sign in
            </button>
          )}
        </div>
      </header>

      {/* Match Switcher */}
      <nav className="match-switcher" aria-label="Available live matches">
        {matches.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`match-chip ${m.id === activeMatchId ? 'active' : ''}`}
            onClick={() => onSelectMatch(m.id)}
            aria-pressed={m.id === activeMatchId}
          >
            <span className="status-dot" style={{ background: m.status === 'live' ? '#00d084' : '#667b8d' }} />
            <span>{m.shortTitle}</span>
            {m.scoreboard && (
              <span className="tabular text-dim">
                {m.scoreboard.battingTeam} {m.scoreboard.runs}/{m.scoreboard.wickets}
              </span>
            )}
          </button>
        ))}
      </nav>

      {/* Hero Live Scoreboard */}
      <section
        className={`hero-board ${
          flashType === 'wicket'
            ? 'flash-wicket'
            : flashType === 'six'
              ? 'flash-six'
              : flashType === 'four'
                ? 'flash-four'
                : ''
        }`}
        aria-label="Live scoreboard"
        aria-live="polite"
      >
        <div className="hero-meta">
          <div className="hero-meta-badges">
            <span className="badge badge-blue">{match?.format || 'T10'}</span>
            <span className="badge">Innings {scoreboard?.currentInnings || 1}</span>
            {match?.venue && (
              <span className="flex-row" style={{ gap: 4 }}>
                <MapPin size={12} aria-hidden="true" />
                {match.venue}
              </span>
            )}
          </div>
          <div className="hero-meta-badges">
            <span className="badge" title="Live fans connected to this match">
              <Users size={11} aria-hidden="true" />
              <span className="tabular">{viewers}</span> watching
            </span>
            <span className="badge tabular" title="Last received delivery sequence number">
              seq #{scoreboard?.lastSeq ?? 0}
            </span>
          </div>
        </div>

        <div className="hero-main">
          <div>
            {prevInn && (
              <div className="text-muted tabular" style={{ fontSize: '0.82rem', marginBottom: 4 }}>
                {prevInn.battingTeam}: {prevInn.runs}/{prevInn.wickets} ({prevInn.overs} ov)
              </div>
            )}
            <div className="score-block">
              <span className="team-badge-lg">{scoreboard?.battingTeam || match?.teamACode || 'IND'}</span>
              <span className="score-big tabular">
                {scoreboard ? `${scoreboard.runs}/${scoreboard.wickets}` : '—/—'}
              </span>
              <span className="overs-big tabular">
                ({scoreboard ? `${scoreboard.overs}` : '0.0'}/{scoreboard?.totalOvers || 10} ov)
              </span>
            </div>
          </div>

          <div className="hero-stats-grid">
            <div className="stat-item">
              <span className="stat-label">CRR</span>
              <span className="stat-val tabular">{scoreboard ? scoreboard.runRate.toFixed(2) : '0.00'}</span>
            </div>
            {scoreboard?.target !== null && scoreboard?.target !== undefined && (
              <>
                <div className="stat-item">
                  <span className="stat-label">Target</span>
                  <span className="stat-val tabular">{scoreboard.target}</span>
                </div>
                <div className="stat-item">
                  <span className="stat-label">RRR</span>
                  <span className="stat-val tabular" style={{ color: '#fbbf24' }}>
                    {scoreboard.requiredRunRate.toFixed(2)}
                  </span>
                </div>
              </>
            )}
            <div className="stat-item">
              <span className="stat-label">4s / 6s</span>
              <span className="stat-val tabular">
                {scoreboard?.fours ?? 0} / {scoreboard?.sixes ?? 0}
              </span>
            </div>
            {activeInn?.overSummaries?.length >= 2 && (
              <div className="stat-item">
                <span className="stat-label">Momentum</span>
                <RunRateSparkline overSummaries={activeInn.overSummaries} />
              </div>
            )}
          </div>
        </div>

        <div className="hero-bottom">
          <div className="status-text">
            {scoreboard?.statusText || match?.toss || 'Connecting to live match feed...'}
          </div>
          <div className="over-chips" aria-label="Current over deliveries">
            <span className="over-chips-label">This over</span>
            {overBalls.length > 0 ? (
              overBalls.map((chip, idx) => (
                <span key={`${chip}-${idx}`} className={chipClass(chip)}>
                  {chip}
                </span>
              ))
            ) : (
              (scoreboard?.recentBalls?.slice(0, 6).reverse() || []).map((b) => {
                const c = ballToChip(b);
                return (
                  <span key={b.seq} className={chipClass(c)} title={`Over ${b.displayOver}`}>
                    {c}
                  </span>
                );
              })
            )}
          </div>
        </div>
      </section>
    </>
  );
}
