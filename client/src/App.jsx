import { useState, useEffect, useRef, useCallback } from 'react';
import { Radio, ClipboardList, Trophy, MessageSquare, Sparkles, WifiOff, RefreshCw } from 'lucide-react';
import {
  apiRequest,
  buildWsUrl,
  getStoredAuth,
  setStoredAuth,
  saveOfflineSnapshot,
  loadOfflineSnapshot,
} from './api.js';
import { mergeScoreboardSnapshot } from './scoreboardMerge.js';
import ScoreboardHeader from './components/ScoreboardHeader.jsx';
import BallFeed from './components/BallFeed.jsx';
import ScorecardTab from './components/ScorecardTab.jsx';
import PredictionsTab from './components/PredictionsTab.jsx';
import ChatTab from './components/ChatTab.jsx';
import AskTab from './components/AskTab.jsx';
import AdminBar from './components/AdminBar.jsx';
import AuthModal from './components/AuthModal.jsx';

function playWicketChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(240, ctx.currentTime + 0.35);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.42);
  } catch {
    // Audio blocked by browser policy
  }
}

export default function App() {
  const initialAuth = getStoredAuth();
  const [token, setToken] = useState(initialAuth.token);
  const [user, setUser] = useState(initialAuth.user);
  const [showAuth, setShowAuth] = useState(false);

  const [matches, setMatches] = useState([]);
  const [activeMatchId, setActiveMatchId] = useState('demo');
  const [matchDetail, setMatchDetail] = useState(null);
  const [scoreboard, setScoreboard] = useState(null);
  const [balls, setBalls] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [predStatus, setPredStatus] = useState(null);
  const [chatMessages, setChatMessages] = useState([]);
  const [metrics, setMetrics] = useState(null);
  const [simulatorRunning, setSimulatorRunning] = useState(true);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [offlineSavedAt, setOfflineSavedAt] = useState(null);
  const [connStatus, setConnStatus] = useState('syncing');
  const [viewers, setViewers] = useState(0);
  const [lastReplayCount, setLastReplayCount] = useState(0);

  const [flashType, setFlashType] = useState(null);
  const [toast, setToast] = useState(null);
  const [alertsEnabled, setAlertsEnabled] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem('krikbuzz_alerts') === '1'
  );
  const [adminBusy, setAdminBusy] = useState(false);

  // Navigation tabs
  const [leftTab, setLeftTab] = useState('feed'); // 'feed' | 'scorecard'
  const [rightTab, setRightTab] = useState('predictions'); // 'predictions' | 'chat' | 'ask'
  const [mobileTab, setMobileTab] = useState('live'); // 'live' | 'scorecard' | 'predictions' | 'chat' | 'ask'

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const reconnectAttemptsRef = useRef(0);
  const alertsEnabledRef = useRef(alertsEnabled);

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  // Network online/offline listeners
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => {
      setIsOffline(true);
      setConnStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Validate stored token on mount
  useEffect(() => {
    if (!token) return;
    apiRequest('/api/auth/me', { token })
      .then((res) => {
        setUser(res.user);
        setStoredAuth(token, res.user);
      })
      .catch(() => {
        setToken(null);
        setUser(null);
        setStoredAuth(null, null);
      });
  }, []);

  const showToast = useCallback((title, body) => {
    setToast({ title, body, id: Date.now() });
    setTimeout(() => setToast(null), 5000);
  }, []);

  const triggerWicketNotification = useCallback(
    (evt) => {
      showToast(evt.title, evt.body);
      if (!alertsEnabledRef.current) return;
      playWicketChime();
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready
          .then((reg) => {
            reg.showNotification(evt.title, {
              body: evt.body,
              icon: '/icon.svg',
              tag: `wicket-${evt.matchId}-${evt.seq}`,
            });
          })
          .catch(() => {});
      } else {
        try {
          new Notification(evt.title, { body: evt.body, icon: '/icon.svg' });
        } catch {
          // ignore
        }
      }
    },
    [showToast]
  );

  const refreshAuxiliaryData = useCallback(
    async (matchId, authToken) => {
      try {
        const [matchesRes, detailRes, lbRes, predRes, metricsRes] = await Promise.all([
          apiRequest('/api/matches'),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions/status`, { token: authToken }),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/metrics`),
        ]);
        setMatches(matchesRes.matches || []);
        setMatchDetail(detailRes.match);
        setScoreboard(detailRes.scoreboard);
        setSummaries(detailRes.scoreboard?.inningsSummaries || []);
        setViewers(detailRes.viewers ?? 0);
        setSimulatorRunning(Boolean(detailRes.simulatorRunning));
        setLeaderboard(lbRes.leaderboard || []);
        setPredStatus(predRes);
        setMetrics(metricsRes);
        saveOfflineSnapshot(matchId, {
          match: detailRes.match,
          scoreboard: detailRes.scoreboard,
        });
        setOfflineSavedAt(null);
      } catch {
        // non-fatal background refresh failure
      }
    },
    []
  );

  // Initial load for selected match (with offline snapshot fallback!)
  const loadMatch = useCallback(
    async (matchId, authToken) => {
      setLoading(true);
      setLoadError('');
      setLastReplayCount(0);
      try {
        const [matchesRes, detailRes, ballsRes, lbRes, predRes, chatRes, metricsRes] = await Promise.all([
          apiRequest('/api/matches'),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=0`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions/status`, { token: authToken }),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat?limit=60`),
          apiRequest(`/api/matches/${encodeURIComponent(matchId)}/metrics`),
        ]);

        setMatches(matchesRes.matches || []);
        setMatchDetail(detailRes.match);
        setScoreboard(detailRes.scoreboard);
        setSummaries(detailRes.scoreboard?.inningsSummaries || []);
        setViewers(detailRes.viewers ?? 0);
        setSimulatorRunning(Boolean(detailRes.simulatorRunning));

        const fetchedBalls = ballsRes.balls || [];
        const newestFirst = [...fetchedBalls].reverse().slice(0, 120);
        setBalls(newestFirst);
        lastSeqRef.current = ballsRes.lastSeq || (fetchedBalls.length ? fetchedBalls[fetchedBalls.length - 1].seq : 0);

        setLeaderboard(lbRes.leaderboard || []);
        setPredStatus(predRes);
        setChatMessages(chatRes.messages || []);
        setMetrics(metricsRes);
        setIsOffline(false);
        setOfflineSavedAt(null);

        saveOfflineSnapshot(matchId, {
          match: detailRes.match,
          scoreboard: detailRes.scoreboard,
          balls: newestFirst.slice(0, 40),
        });
      } catch (err) {
        // Fallback to cached offline scorecard (PWA bonus!)
        const cached = loadOfflineSnapshot(matchId);
        if (cached) {
          setMatchDetail(cached.match);
          setScoreboard(cached.scoreboard);
          if (cached.balls) setBalls(cached.balls);
          setOfflineSavedAt(cached.savedAt);
          setIsOffline(true);
          setConnStatus('offline');
        } else {
          setLoadError(err.message || 'Unable to load live match data.');
        }
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Load on match switch
  useEffect(() => {
    lastSeqRef.current = 0;
    loadMatch(activeMatchId, token);
  }, [activeMatchId]);

  // Refresh user-specific prediction status when auth changes
  useEffect(() => {
    if (!loading) {
      apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/predictions/status`, { token })
        .then(setPredStatus)
        .catch(() => {});
    }
  }, [token, activeMatchId]);

  // WebSocket connection with ordered replay-before-live & exponential backoff reconnect
  useEffect(() => {
    let cancelled = false;

    function connect() {
      if (cancelled) return;
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }

      setConnStatus(reconnectAttemptsRef.current > 0 ? 'syncing' : 'syncing');
      const ws = new WebSocket(buildWsUrl(activeMatchId, lastSeqRef.current));
      wsRef.current = ws;

      let replayedInSession = 0;

      ws.onopen = () => {
        if (cancelled) return;
        reconnectAttemptsRef.current = 0;
        setConnStatus('live');
        setIsOffline(false);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'hello') {
          setViewers(msg.viewers ?? 0);
          return;
        }

        if (msg.type === 'presence') {
          setViewers(msg.viewers ?? 0);
          return;
        }

        if (msg.type === 'ball') {
          if (msg.seq <= lastSeqRef.current) return;
          lastSeqRef.current = msg.seq;

          if (msg.replayed) {
            replayedInSession += 1;
            setLastReplayCount(replayedInSession);
          }

          setBalls((prev) => {
            if (prev.some((b) => b.seq === msg.seq)) return prev;
            return [msg, ...prev].slice(0, 120);
          });

          if (!msg.replayed) {
            if (msg.isWicket) {
              setFlashType('wicket');
              setTimeout(() => setFlashType(null), 1600);
            } else if (msg.isSix) {
              setFlashType('six');
              setTimeout(() => setFlashType(null), 1200);
            } else if (msg.isFour) {
              setFlashType('four');
              setTimeout(() => setFlashType(null), 1000);
            }
          }

          // Update compact scoreboard immediately without clobbering full innings tables
          if (msg.scoreboard) {
            setScoreboard((prev) => mergeScoreboardSnapshot(prev, msg.scoreboard, msg.seq));
          }

          if (!msg.replayed) {
            refreshAuxiliaryData(activeMatchId, token);
          }
          return;
        }

        if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq
                ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource || 'llm' }
                : b
            )
          );
          return;
        }

        if (msg.type === 'chat' && msg.message) {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev.slice(-149), msg.message];
          });
          return;
        }

        if (msg.type === 'prediction_scored') {
          if (msg.leaderboard) setLeaderboard(msg.leaderboard);
          refreshAuxiliaryData(activeMatchId, token);
          return;
        }

        if (msg.type === 'innings_summary' && msg.summary) {
          setSummaries((prev) => {
            const exists = prev.some((s) => s.innings === msg.summary.innings && s.matchRound === msg.summary.matchRound);
            if (exists) return prev;
            return [...prev, msg.summary];
          });
          return;
        }

        if (msg.type === 'wicket_alert') {
          triggerWicketNotification(msg);
          return;
        }

        if (msg.type === 'match_reset') {
          setSummaries([]);
          if (msg.scoreboard) {
            setScoreboard((prev) => mergeScoreboardSnapshot(prev, msg.scoreboard, msg.scoreboard.lastSeq));
          }
          refreshAuxiliaryData(activeMatchId, token);
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnStatus(navigator.onLine ? 'syncing' : 'offline');
        const delay = Math.min(1000 * Math.pow(1.6, reconnectAttemptsRef.current), 8000);
        reconnectAttemptsRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // handled by onclose
        }
      };
    }

    // Wait a tick until initial match load completes so since=<lastSeq> matches DB cleanly
    if (!loading) {
      connect();
    }

    return () => {
      cancelled = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [activeMatchId, loading, token, refreshAuxiliaryData, triggerWicketNotification]);

  // Auth handlers
  async function handleLogin({ email, password }) {
    const res = await apiRequest('/api/auth/login', { method: 'POST', body: { email, password } });
    setToken(res.token);
    setUser(res.user);
    setStoredAuth(res.token, res.user);
  }

  async function handleSignup({ name, email, password }) {
    const res = await apiRequest('/api/auth/signup', { method: 'POST', body: { name, email, password } });
    setToken(res.token);
    setUser(res.user);
    setStoredAuth(res.token, res.user);
  }

  function handleLogout() {
    setToken(null);
    setUser(null);
    setStoredAuth(null, null);
  }

  async function handleToggleAlerts() {
    if (alertsEnabled) {
      setAlertsEnabled(false);
      localStorage.setItem('krikbuzz_alerts', '0');
      return;
    }
    if (typeof Notification === 'undefined') {
      showToast('Notifications unavailable', 'Your browser does not support desktop notifications.');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      setAlertsEnabled(true);
      localStorage.setItem('krikbuzz_alerts', '1');
      showToast('Wicket Alerts Enabled', 'You will be notified immediately whenever a wicket falls!');
    } else {
      showToast('Permission Blocked', 'Allow notifications in your browser settings to get wicket alerts.');
    }
  }

  async function handleSubmitPrediction(payload) {
    const res = await apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/predictions`, {
      method: 'POST',
      token,
      body: payload,
    });
    const status = await apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/predictions/status`, { token });
    setPredStatus(status);
    return res;
  }

  async function handleSendChat(text) {
    const res = await apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/chat`, {
      method: 'POST',
      token,
      body: { text },
    });
    if (res.message) {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        return [...prev.slice(-149), res.message];
      });
    }
    return res;
  }

  async function handleAsk(question) {
    return apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/ask`, {
      method: 'POST',
      token,
      body: { question },
    });
  }

  async function handleSimulate(payload) {
    setAdminBusy(true);
    try {
      const res = await apiRequest(`/api/matches/${encodeURIComponent(activeMatchId)}/simulate`, {
        method: 'POST',
        token,
        body: payload,
      });
      if (payload.action === 'start') setSimulatorRunning(true);
      if (payload.action === 'pause') setSimulatorRunning(false);
      await refreshAuxiliaryData(activeMatchId, token);
      return res;
    } catch (err) {
      showToast('Admin Action Failed', err.message);
    } finally {
      setAdminBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <ScoreboardHeader
        matches={matches}
        activeMatchId={activeMatchId}
        onSelectMatch={(id) => {
          setActiveMatchId(id);
          setBalls([]);
          setSummaries([]);
        }}
        match={matchDetail}
        scoreboard={scoreboard}
        connStatus={connStatus}
        viewers={viewers}
        flashType={flashType}
        alertsEnabled={alertsEnabled}
        onToggleAlerts={handleToggleAlerts}
        user={user}
        onOpenAuth={() => setShowAuth(true)}
        onLogout={handleLogout}
        isOffline={isOffline}
      />

      {/* Offline cached scorecard indicator (PWA bonus) */}
      {(isOffline || offlineSavedAt) && (
        <div className="banner banner-warn" role="status">
          <span className="flex-row">
            <WifiOff size={15} />
            <span>
              You are offline — showing cached scorecard
              {offlineSavedAt ? ` from ${new Date(offlineSavedAt).toLocaleTimeString()}` : ''}.
            </span>
          </span>
          <button type="button" className="btn btn-sm" onClick={() => loadMatch(activeMatchId, token)}>
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}

      {loadError && !scoreboard && (
        <div className="banner banner-error" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn btn-sm" onClick={() => loadMatch(activeMatchId, token)}>
            Retry
          </button>
        </div>
      )}

      {/* Admin-only controls */}
      {user?.role === 'admin' && (
        <AdminBar
          simulatorRunning={simulatorRunning}
          metrics={metrics}
          onSimulate={handleSimulate}
          busy={adminBusy}
        />
      )}

      {/* Main Content */}
      <main>
        {/* Desktop layout */}
        <div className="desktop-only">
          <div className="workspace-grid">
            <div>
              <div className="tabs-bar" role="tablist" aria-label="Match feed and scorecard">
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'feed'}
                  className={`tab-btn ${leftTab === 'feed' ? 'active' : ''}`}
                  onClick={() => setLeftTab('feed')}
                >
                  <Radio size={14} /> Live Feed
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={leftTab === 'scorecard'}
                  className={`tab-btn ${leftTab === 'scorecard' ? 'active' : ''}`}
                  onClick={() => setLeftTab('scorecard')}
                >
                  <ClipboardList size={14} /> Full Scorecard
                </button>
              </div>
              {leftTab === 'feed' ? (
                <BallFeed
                  balls={balls}
                  summaries={summaries}
                  loading={loading}
                  lastReplayCount={lastReplayCount}
                />
              ) : (
                <ScorecardTab scoreboard={scoreboard} />
              )}
            </div>

            <div style={{ position: 'sticky', top: 72 }}>
              <div className="tabs-bar" role="tablist" aria-label="Interactive fan panels">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'predictions'}
                  className={`tab-btn ${rightTab === 'predictions' ? 'active' : ''}`}
                  onClick={() => setRightTab('predictions')}
                >
                  <Trophy size={14} /> Predict
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'chat'}
                  className={`tab-btn ${rightTab === 'chat' ? 'active' : ''}`}
                  onClick={() => setRightTab('chat')}
                >
                  <MessageSquare size={14} /> Chat
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'ask'}
                  className={`tab-btn ${rightTab === 'ask' ? 'active' : ''}`}
                  onClick={() => setRightTab('ask')}
                >
                  <Sparkles size={14} /> Ask AI
                </button>
              </div>

              {rightTab === 'predictions' && (
                <PredictionsTab
                  predStatus={predStatus}
                  leaderboard={leaderboard}
                  user={user}
                  onSubmitPrediction={handleSubmitPrediction}
                  onOpenAuth={() => setShowAuth(true)}
                />
              )}
              {rightTab === 'chat' && (
                <ChatTab
                  messages={chatMessages}
                  user={user}
                  onSendMessage={handleSendChat}
                  onOpenAuth={() => setShowAuth(true)}
                />
              )}
              {rightTab === 'ask' && <AskTab onAsk={handleAsk} />}
            </div>
          </div>
        </div>

        {/* Mobile single-column view */}
        <div className="mobile-only" style={{ marginTop: 14 }}>
          {mobileTab === 'live' && (
            <BallFeed
              balls={balls}
              summaries={summaries}
              loading={loading}
              lastReplayCount={lastReplayCount}
            />
          )}
          {mobileTab === 'scorecard' && <ScorecardTab scoreboard={scoreboard} />}
          {mobileTab === 'predictions' && (
            <PredictionsTab
              predStatus={predStatus}
              leaderboard={leaderboard}
              user={user}
              onSubmitPrediction={handleSubmitPrediction}
              onOpenAuth={() => setShowAuth(true)}
            />
          )}
          {mobileTab === 'chat' && (
            <ChatTab
              messages={chatMessages}
              user={user}
              onSendMessage={handleSendChat}
              onOpenAuth={() => setShowAuth(true)}
            />
          )}
          {mobileTab === 'ask' && <AskTab onAsk={handleAsk} />}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'live' ? 'active' : ''}`}
          onClick={() => setMobileTab('live')}
          aria-current={mobileTab === 'live' ? 'page' : undefined}
        >
          <Radio size={18} />
          <span>Live</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'scorecard' ? 'active' : ''}`}
          onClick={() => setMobileTab('scorecard')}
          aria-current={mobileTab === 'scorecard' ? 'page' : undefined}
        >
          <ClipboardList size={18} />
          <span>Scorecard</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'predictions' ? 'active' : ''}`}
          onClick={() => setMobileTab('predictions')}
          aria-current={mobileTab === 'predictions' ? 'page' : undefined}
        >
          <Trophy size={18} />
          <span>Predict</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'chat' ? 'active' : ''}`}
          onClick={() => setMobileTab('chat')}
          aria-current={mobileTab === 'chat' ? 'page' : undefined}
        >
          <MessageSquare size={18} />
          <span>Chat</span>
        </button>
        <button
          type="button"
          className={`mobile-nav-btn ${mobileTab === 'ask' ? 'active' : ''}`}
          onClick={() => setMobileTab('ask')}
          aria-current={mobileTab === 'ask' ? 'page' : undefined}
        >
          <Sparkles size={18} />
          <span>Ask AI</span>
        </button>
      </nav>

      {/* Wicket Toast Alert */}
      {toast && (
        <div className="toast" role="alert" aria-live="assertive">
          <div style={{ fontWeight: 800, color: '#f87171', marginBottom: 3 }}>{toast.title}</div>
          <div style={{ color: '#eef5fa', fontSize: '0.8rem' }}>{toast.body}</div>
        </div>
      )}

      {/* Auth Modal */}
      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onLogin={handleLogin}
          onSignup={handleSignup}
        />
      )}
    </div>
  );
}
