import { useState, useEffect, useRef } from 'react';
import { MessageSquare, Send, ShieldAlert, ShieldCheck } from 'lucide-react';

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function ChatTab({ messages, user, onSendMessage, onOpenAuth }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorBanner, setErrorBanner] = useState(null);
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!user) {
      onOpenAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setErrorBanner(null);
    try {
      await onSendMessage(trimmed);
      setText('');
    } catch (err) {
      if (err.status === 422) {
        setErrorBanner({ kind: 'mod', text: err.message || 'Message blocked by AI moderation.' });
      } else if (err.status === 429) {
        setErrorBanner({ kind: 'rate', text: err.message || 'Slow down! Max 5 messages per 10 seconds.' });
      } else {
        setErrorBanner({ kind: 'err', text: err.message });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="card">
      <div className="card-header">
        <h3 className="card-title">
          <MessageSquare size={15} className="text-emerald" aria-hidden="true" />
          Live Fan Chat
        </h3>
        <span className="badge" title="Rate limit: 5 messages per 10 seconds, AI moderated">
          <ShieldCheck size={11} /> Moderated · 5/10s
        </span>
      </div>

      <div className="chat-messages" role="log" aria-live="polite" aria-label="Live fan chat messages">
        {messages.length === 0 ? (
          <div className="empty-state">
            No messages yet. Start the banter for this match!
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`chat-bubble ${user && user.id === msg.userId ? 'self' : ''}`}>
              <div className="chat-bubble-head">
                <span className="chat-author">
                  {msg.userName}
                  {msg.userRole === 'admin' && (
                    <span className="badge badge-purple" style={{ marginLeft: 5 }}>Admin</span>
                  )}
                </span>
                <span className="chat-time tabular">{formatTime(msg.createdAt)}</span>
              </div>
              <div>{msg.text}</div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {errorBanner && (
        <div style={{ padding: '0 14px 10px' }}>
          <div
            className={`banner ${errorBanner.kind === 'rate' ? 'banner-warn' : 'banner-error'}`}
            style={{ marginTop: 0 }}
            role="alert"
          >
            <span className="flex-row">
              <ShieldAlert size={15} />
              <span>{errorBanner.text}</span>
            </span>
          </div>
        </div>
      )}

      <form className="chat-form" onSubmit={handleSubmit}>
        <label htmlFor="chat-input" className="sr-only">
          Fan chat message
        </label>
        <input
          id="chat-input"
          className="input"
          type="text"
          maxLength={500}
          placeholder={user ? 'Cheer your team...' : 'Sign in to join fan chat...'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={sending}
        />
        <button type="submit" className="btn btn-primary" disabled={sending || (user && !text.trim())} aria-label="Send chat message">
          <Send size={15} />
        </button>
      </form>
    </div>
  );
}
