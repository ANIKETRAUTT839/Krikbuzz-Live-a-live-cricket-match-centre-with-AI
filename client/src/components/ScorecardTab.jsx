import { useState, useEffect } from 'react';
import { ClipboardList, BarChart3 } from 'lucide-react';

export default function ScorecardTab({ scoreboard }) {
  const [selectedInnings, setSelectedInnings] = useState(scoreboard?.currentInnings || 1);

  useEffect(() => {
    if (scoreboard?.currentInnings && selectedInnings > scoreboard.currentInnings) {
      setSelectedInnings(scoreboard.currentInnings);
    }
  }, [scoreboard?.currentInnings, selectedInnings]);

  if (!scoreboard) {
    return (
      <div className="card">
        <div className="empty-state">Scorecard is loading...</div>
      </div>
    );
  }

  const inn = scoreboard.innings?.[selectedInnings] || scoreboard.innings?.[1];
  const maxOverRuns = Math.max(12, ...(inn?.overSummaries || []).map((o) => o.runs));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="tabs-bar" role="tablist" aria-label="Select innings scorecard">
        <button
          type="button"
          role="tab"
          aria-selected={selectedInnings === 1}
          className={`tab-btn ${selectedInnings === 1 ? 'active' : ''}`}
          onClick={() => setSelectedInnings(1)}
        >
          1st: {scoreboard.innings?.[1]?.battingTeam} {scoreboard.innings?.[1]?.runs}/{scoreboard.innings?.[1]?.wickets}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={selectedInnings === 2}
          className={`tab-btn ${selectedInnings === 2 ? 'active' : ''}`}
          onClick={() => setSelectedInnings(2)}
        >
          2nd: {scoreboard.innings?.[2]?.battingTeam} {scoreboard.innings?.[2]?.runs}/{scoreboard.innings?.[2]?.wickets}
        </button>
      </div>

      {/* Batting Table */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            <ClipboardList size={15} className="text-emerald" aria-hidden="true" />
            Batting — {inn.battingTeam}
          </h3>
          <span className="badge tabular">
            {inn.runs}/{inn.wickets} ({inn.overs} ov, RR {inn.runRate.toFixed(2)})
          </span>
        </div>
        {inn.battingStats.length === 0 ? (
          <div className="empty-state">Innings has not started yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="score-table">
              <thead>
                <tr>
                  <th>Batter</th>
                  <th className="num">R</th>
                  <th className="num">B</th>
                  <th className="num">4s</th>
                  <th className="num">6s</th>
                  <th className="num">SR</th>
                </tr>
              </thead>
              <tbody>
                {inn.battingStats.map((b) => (
                  <tr key={b.name}>
                    <td>
                      <span className="batter-name">
                        {b.name}
                        {!b.isOut ? ' *' : ''}
                      </span>
                      <span className={`batter-dismissal ${!b.isOut ? 'batter-notout' : ''}`}>
                        {b.dismissal}
                      </span>
                    </td>
                    <td className="num"><strong>{b.runs}</strong></td>
                    <td className="num text-muted">{b.balls}</td>
                    <td className="num text-muted">{b.fours}</td>
                    <td className="num text-muted">{b.sixes}</td>
                    <td className="num text-muted">{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="card-body" style={{ borderTop: '1px solid var(--border)', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          <div className="flex-between">
            <span>
              <strong>Extras:</strong> {inn.extras.total} (wd {inn.extras.wide}, nb {inn.extras.noball}, b {inn.extras.bye}, lb {inn.extras.legbye})
            </span>
            <span className="tabular">
              <strong>Dots:</strong> {inn.dotBalls}
            </span>
          </div>
        </div>
      </div>

      {/* Bowling Table */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Bowling — {inn.bowlingTeam}</h3>
        </div>
        {inn.bowlingStats.length === 0 ? (
          <div className="empty-state">No overs bowled yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="score-table">
              <thead>
                <tr>
                  <th>Bowler</th>
                  <th className="num">O</th>
                  <th className="num">M</th>
                  <th className="num">R</th>
                  <th className="num">W</th>
                  <th className="num">ECON</th>
                </tr>
              </thead>
              <tbody>
                {inn.bowlingStats.map((bw) => (
                  <tr key={bw.name}>
                    <td className="batter-name">{bw.name}</td>
                    <td className="num text-muted">{bw.overs}</td>
                    <td className="num text-muted">{bw.maidens}</td>
                    <td className="num text-muted">{bw.runs}</td>
                    <td className="num"><strong>{bw.wickets}</strong></td>
                    <td className="num text-muted">{bw.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Over-by-Over Runs Chart */}
      {inn.overSummaries.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              <BarChart3 size={15} className="text-emerald" aria-hidden="true" />
              Over-by-Over Runs
            </h3>
            <div className="flex-row" style={{ gap: 6, fontSize: '0.66rem' }}>
              <span className="badge badge-blue">0-5</span>
              <span className="badge badge-emerald">6-10</span>
              <span className="badge badge-amber">11+</span>
            </div>
          </div>
          <div className="card-body">
            <div className="over-chart" aria-label="Over by over runs bar chart">
              {inn.overSummaries.map((ov) => {
                const pct = Math.max(8, Math.round((ov.runs / maxOverRuns) * 80));
                const colorCls = ov.runs <= 5 ? 'b-low' : ov.runs <= 10 ? 'b-mid' : 'b-high';
                return (
                  <div key={ov.over} className="over-bar-col" title={`Over ${ov.over}: ${ov.runs} runs, ${ov.wickets} wkts (${ov.bowler})`}>
                    <span className="over-bar-val tabular">{ov.runs}</span>
                    <div className={`over-bar ${colorCls}`} style={{ height: `${pct}%` }} />
                    <span className="over-bar-lbl tabular">O{ov.over}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Fall of Wickets */}
      {inn.fallOfWickets.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Fall of Wickets</h3>
          </div>
          <div className="card-body" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {inn.fallOfWickets.map((fow) => (
              <span key={fow.wicketNumber} className="badge badge-red tabular">
                {fow.runs}/{fow.wicketNumber} ({fow.batsman}, {fow.over})
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
