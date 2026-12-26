import { Sparkles, Radio } from 'lucide-react';

function ballBadge(ball) {
  if (ball.isWicket) return { text: 'W', cls: 'ball-chip wicket' };
  if (ball.extraType === 'wide') return { text: ball.runs > 1 ? `${ball.runs}Wd` : 'Wd', cls: 'ball-chip extra' };
  if (ball.extraType === 'noball') return { text: ball.batterRuns > 0 ? `${ball.runs}Nb` : 'Nb', cls: 'ball-chip extra' };
  if (ball.extraType === 'legbye') return { text: `${ball.runs}Lb`, cls: 'ball-chip extra' };
  if (ball.extraType === 'bye') return { text: `${ball.runs}B`, cls: 'ball-chip extra' };
  if (ball.isSix) return { text: '6', cls: 'ball-chip six' };
  if (ball.isFour) return { text: '4', cls: 'ball-chip four' };
  if (ball.runs === 0) return { text: '0', cls: 'ball-chip dot' };
  return { text: String(ball.runs), cls: 'ball-chip run' };
}

export default function BallFeed({ balls, summaries, loading, lastReplayCount }) {
  return (
    <div className="card">
      <div className="card-header">
        <h2 className="card-title">
          <Radio size={15} className="text-emerald" aria-hidden="true" />
          Ball-by-Ball Commentary
        </h2>
        <div className="flex-row">
          {lastReplayCount > 0 && (
            <span className="badge badge-amber" title="Missed balls recovered seamlessly via WebSocket replay">
              Replayed {lastReplayCount}
            </span>
          )}
          <span className="badge tabular">{balls.length} balls</span>
        </div>
      </div>

      {/* G2: Innings Summaries */}
      {summaries && summaries.length > 0 && (
        <div>
          {summaries.map((s) => (
            <div key={s.id || `${s.matchRound}-${s.innings}`} className="summary-card">
              <h4>
                <Sparkles size={14} aria-hidden="true" />
                Innings {s.innings} Summary — {s.battingTeam} {s.totalRuns}/{s.wickets} ({s.overs} ov)
                <span className="badge badge-emerald" style={{ marginLeft: 'auto' }}>
                  {s.source === 'llm' ? 'AI' : 'Grounded'}
                </span>
              </h4>
              <p style={{ margin: 0, fontSize: '0.8rem', color: '#93a7b8' }}>{s.summaryText}</p>
              <ul>
                {(s.highlights || []).map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="skeleton" style={{ width: '80%' }} />
          <div className="skeleton" style={{ width: '95%' }} />
          <div className="skeleton" style={{ width: '70%' }} />
        </div>
      ) : balls.length === 0 ? (
        <div className="empty-state">
          Waiting for the first delivery to be bowled...
        </div>
      ) : (
        <div className="feed-list" role="log" aria-live="polite" aria-label="Ball by ball commentary feed">
          {balls.map((ball) => {
            const chip = ballBadge(ball);
            return (
              <article key={ball.seq} className="feed-item">
                <div className="feed-over tabular">
                  <span>{ball.displayOver}</span>
                  <span className="feed-seq">#{ball.seq}</span>
                </div>
                <div>
                  <span className={chip.cls} aria-label={`${ball.runs} runs${ball.isWicket ? ' wicket' : ''}`}>
                    {chip.text}
                  </span>
                </div>
                <div>
                  <div className="feed-text">{ball.commentary}</div>
                  <div className="feed-meta">
                    <span>
                      {ball.battingTeam}
                      {ball.scoreboard ? ` ${ball.scoreboard.runs}/${ball.scoreboard.wickets}` : ''}
                    </span>
                    {!ball.isLegal && <span className="badge badge-blue">Extra</span>}
                    {ball.replayed && <span className="badge badge-amber">Synced</span>}
                    {ball.commentarySource === 'llm' && (
                      <span className="badge badge-purple">
                        <Sparkles size={10} /> AI
                      </span>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
