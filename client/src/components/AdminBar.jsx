import { ShieldCheck, Play, Pause, StepForward, FastForward, RotateCcw, Flame, Zap } from 'lucide-react';

export default function AdminBar({ simulatorRunning, metrics, onSimulate, busy }) {
  return (
    <div className="admin-bar" role="region" aria-label="Admin simulator controls">
      <div className="admin-bar-title">
        <ShieldCheck size={15} aria-hidden="true" />
        Admin Controls
        {metrics && (
          <span className="badge tabular" style={{ marginLeft: 4 }}>
            {metrics.pubsubMode} · avg {metrics.avgFanoutMs}ms
          </span>
        )}
      </div>

      <div className="admin-controls">
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => onSimulate({ action: simulatorRunning ? 'pause' : 'start' })}
        >
          {simulatorRunning ? <Pause size={13} /> : <Play size={13} />}
          {simulatorRunning ? 'Pause' : 'Auto'}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={busy}
          onClick={() => onSimulate({ action: 'step' })}
        >
          <StepForward size={13} />
          +1 Ball
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => onSimulate({ action: 'burst', count: 6 })}
        >
          <FastForward size={13} />
          +6 Balls
        </button>
        <button
          type="button"
          className="btn btn-sm btn-amber"
          disabled={busy}
          onClick={() => onSimulate({ action: 'step', override: { batterRuns: 6 } })}
        >
          <Zap size={13} />
          Six
        </button>
        <button
          type="button"
          className="btn btn-sm btn-danger"
          disabled={busy}
          onClick={() => onSimulate({ action: 'step', override: { isWicket: true, wicketType: 'bowled', batterRuns: 0 } })}
        >
          <Flame size={13} />
          Wicket
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={busy}
          onClick={() => onSimulate({ action: 'reset' })}
        >
          <RotateCcw size={13} />
          Reset
        </button>
      </div>
    </div>
  );
}
