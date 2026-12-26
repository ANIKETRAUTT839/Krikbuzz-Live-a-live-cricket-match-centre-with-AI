const TOKEN_KEY = 'krikbuzz_auth_token';
const USER_KEY = 'krikbuzz_auth_user';
const CACHE_PREFIX = 'krikbuzz_offline_';

export function getStoredAuth() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    return {
      token: token || null,
      user: rawUser ? JSON.parse(rawUser) : null,
    };
  } catch {
    return { token: null, user: null };
  }
}

export function setStoredAuth(token, user) {
  try {
    if (token && user) {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function saveOfflineSnapshot(matchId, payload) {
  try {
    localStorage.setItem(
      `${CACHE_PREFIX}${matchId}`,
      JSON.stringify({ ...payload, savedAt: new Date().toISOString() })
    );
  } catch {
    // ignore quota errors
  }
}

export function loadOfflineSnapshot(matchId) {
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${matchId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export function buildWsUrl(matchId, sinceSeq) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (typeof sinceSeq === 'number' && sinceSeq >= 0) {
    params.set('since', String(sinceSeq));
  }
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}
