import { useState } from 'react';
import { Trophy, Target, Lock, CheckCircle2 } from 'lucide-react';

const BUCKET_OPTIONS = [
  { value: '0-5', label: '0–5', desc: 'Quiet over' },
  { value: '6-10', label: '6–10', desc: 'Steady over' },
  { value: '11+', label: '11+', desc: 'Big over' },
];

export default function PredictionsTab({
  predStatus,
  leaderboard,
  user,
  onSubmitPrediction,
  onOpenAuth,
}) {
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const openOver = predStatus?.openOver;
  const currentInnings = predStatus?.currentInnings || 1;
  const myPredictions = predStatus?.myPredictions || [];
  const distribution = predStatus?.distribution || { '0-5': 0, '6-10': 0, '11+': 0, total: 0 };

  const alreadyPredictedOpen = openOver
    ? myPredictions.find((p) => p.innings === currentInnings && p.over === openOver)
    : null;

  async function handlePredict() {
    if (!user) {
      onOpenAuth();
      return;
    }
    if (!openOver) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await onSubmitPrediction({
        innings: currentInnings,
        over: openOver,
        bucket: selectedBucket,
      });
      setFeedback({ type: 'success', text: `Locked in "${selectedBucket}" for Innings ${currentInnings}, Over ${openOver}!` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Prediction Card */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            <Target size={15} className="text-emerald" aria-hidden="true" />
            Over Runs Prediction
          </h3>
          {openOver ? (
            <span className="badge badge-emerald tabular">
              Inn {currentInnings} · Over {openOver} Open
            </span>
          ) : (
            <span className="badge badge-amber">
              <Lock size={11} /> Locked
            </span>
          )}
        </div>

        <div className="card-body">
          <p className="text-muted" style={{ margin: '0 0 8px', fontSize: '0.78rem' }}>
            Predict runs scored in the upcoming over before it starts.
            <strong style={{ color: '#eef5fa' }}> 10 pts</strong> exact bucket, <strong style={{ color: '#eef5fa' }}>3 pts</strong> adjacent bucket.
          </p>

          {!openOver ? (
            <div className="empty-state" style={{ padding: '14px 8px' }}>
              All overs in this innings have started or completed. Next round opens soon!
            </div>
          ) : alreadyPredictedOpen ? (
            <div className="banner banner-success" style={{ marginTop: 8 }}>
              <span className="flex-row">
                <CheckCircle2 size={16} />
                Your pick for Over {openOver}: <strong>{alreadyPredictedOpen.bucket} runs</strong>
              </span>
              <span className="badge badge-emerald">Locked in</span>
            </div>
          ) : (
            <>
              <div className="bucket-grid" role="radiogroup" aria-label="Select predicted runs bucket">
                {BUCKET_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selectedBucket === opt.value}
                    className={`bucket-btn ${selectedBucket === opt.value ? 'selected' : ''}`}
                    onClick={() => setSelectedBucket(opt.value)}
                  >
                    <span className="bucket-btn-title tabular">{opt.label}</span>
                    <span className="bucket-btn-sub">{opt.desc}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={submitting}
                onClick={handlePredict}
              >
                {user ? (submitting ? 'Submitting...' : `Lock "${selectedBucket}" for Over ${openOver}`) : 'Sign in to Predict'}
              </button>
            </>
          )}

          {feedback && (
            <div className={`banner ${feedback.type === 'success' ? 'banner-success' : 'banner-error'}`} role="alert">
              {feedback.text}
            </div>
          )}

          {/* Community Distribution */}
          {distribution.total > 0 && (
            <div className="mt-3">
              <div className="flex-between text-dim" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase' }}>
                <span>Fan Consensus (Over {openOver})</span>
                <span className="tabular">{distribution.total} votes</span>
              </div>
              <div className="dist-bar-wrap">
                {['0-5', '6-10', '11+'].map((b) => {
                  const pct = distribution.total > 0 ? Math.round(((distribution[b] || 0) / distribution.total) * 100) : 0;
                  return (
                    <div key={b} className="dist-row tabular">
                      <span className="text-muted">{b}</span>
                      <div className="dist-track">
                        <div className="dist-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span style={{ textAlign: 'right' }}>{pct}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* My Predictions */}
          {myPredictions.length > 0 && (
            <div className="mt-3">
              <div className="text-dim mb-2" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase' }}>
                Your Recent Picks
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {myPredictions.slice(0, 5).map((p) => (
                  <div key={p.id} className="flex-between" style={{ fontSize: '0.78rem', padding: '6px 10px', background: 'var(--bg-elevated)', borderRadius: 8 }}>
                    <span className="tabular">
                      Inn {p.innings} · O{p.over} — <strong>{p.bucket}</strong>
                    </span>
                    {p.status === 'scored' ? (
                      <span className={`badge ${p.points === 10 ? 'badge-emerald' : p.points === 3 ? 'badge-amber' : ''}`}>
                        Actual {p.actualRuns} ({p.actualBucket}) · +{p.points} pts
                      </span>
                    ) : (
                      <span className="badge badge-blue">Pending</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Leaderboard */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            <Trophy size={15} style={{ color: '#fbbf24' }} aria-hidden="true" />
            Live Leaderboard
          </h3>
          <span className="badge tabular">{leaderboard.length} fans</span>
        </div>

        {leaderboard.length === 0 ? (
          <div className="empty-state">
            No predictions scored yet. Pick the next over to claim #1!
          </div>
        ) : (
          <div>
            {leaderboard.slice(0, 10).map((entry) => (
              <div key={entry.userId} className="leader-row">
                <span className={`leader-rank ${entry.rank <= 3 ? `r${entry.rank}` : ''}`}>
                  {entry.rank}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {entry.name}
                    {user && user.id === entry.userId && (
                      <span className="badge badge-emerald" style={{ marginLeft: 6 }}>You</span>
                    )}
                  </div>
                  <div className="text-dim tabular" style={{ fontSize: '0.7rem' }}>
                    {entry.exactHits} exact · {entry.adjacentHits} close · {entry.totalScored} scored
                  </div>
                </div>
                <span className="leader-pts">{entry.points} pts</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
