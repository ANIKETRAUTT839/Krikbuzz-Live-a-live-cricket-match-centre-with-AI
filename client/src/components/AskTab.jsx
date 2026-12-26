import { useState, useRef } from 'react';
import { Sparkles, Send, Mic, MicOff, Volume2, ShieldCheck, AlertTriangle } from 'lucide-react';

const QUICK_QUESTIONS = [
  'Who is the top scorer?',
  'Who has the most wickets?',
  'What is the run rate?',
  'How many sixes and fours?',
  'Who got out?',
  'Who will win?',
];

export default function AskTab({ onAsk }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const [speakReplies, setSpeakReplies] = useState(false);
  const recognitionRef = useRef(null);

  async function submitQuestion(qText) {
    const trimmed = qText.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setQuestion('');
    setVoiceNote('');
    try {
      const res = await onAsk(trimmed);
      setHistory((prev) => [
        ...prev,
        {
          id: Date.now() + Math.random(),
          question: trimmed,
          answer: res.answer,
          refused: Boolean(res.refused),
          source: res.source || 'grounded',
        },
      ]);
      if (speakReplies && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(res.answer);
        utter.rate = 1.05;
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setHistory((prev) => [
        ...prev,
        {
          id: Date.now() + Math.random(),
          question: trimmed,
          answer: `Error: ${err.message}`,
          refused: true,
          source: 'error',
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  function handleVoiceToggle() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceNote('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;

    rec.onstart = () => {
      setListening(true);
      setVoiceNote('Listening... ask about the live match');
    };

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      setListening(false);
      if (transcript) {
        setVoiceNote(`Heard: "${transcript}"`);
        submitQuestion(transcript);
      }
    };

    rec.onerror = (event) => {
      setListening(false);
      setVoiceNote(`Voice error: ${event.error || 'could not capture audio'}`);
    };

    rec.onend = () => {
      setListening(false);
    };

    rec.start();
  }

  return (
    <div className="card">
      <div className="card-header">
        <h3 className="card-title">
          <Sparkles size={15} className="text-emerald" aria-hidden="true" />
          Ask the Match AI
        </h3>
        <div className="flex-row">
          <button
            type="button"
            className={`btn btn-sm btn-icon ${speakReplies ? 'btn-active' : ''}`}
            onClick={() => setSpeakReplies((v) => !v)}
            title={speakReplies ? 'Voice readout ON' : 'Read answers aloud'}
            aria-label={speakReplies ? 'Turn off answer voice readout' : 'Turn on answer voice readout'}
            aria-pressed={speakReplies}
          >
            <Volume2 size={14} />
          </button>
          <span className="badge badge-emerald">
            <ShieldCheck size={11} /> Grounded
          </span>
        </div>
      </div>

      <div className="card-body">
        <p className="text-muted" style={{ margin: '0 0 10px', fontSize: '0.77rem' }}>
          Answers strictly from stored match data — never invents stats and refuses what the data cannot prove.
        </p>

        <div className="ask-chips" aria-label="Suggested match questions">
          {QUICK_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              className="ask-chip"
              disabled={loading}
              onClick={() => submitQuestion(q)}
            >
              {q}
            </button>
          ))}
        </div>

        <div className="ask-history" role="log" aria-live="polite" aria-label="Ask the match conversation">
          {history.length === 0 ? (
            <div className="empty-state" style={{ padding: '18px 8px' }}>
              Tap a quick question, type your own, or use the mic to ask by voice!
            </div>
          ) : (
            history.map((item) => (
              <div key={item.id}>
                <div className="ask-entry-q">Q: {item.question}</div>
                <div className={`ask-entry-a ${item.refused ? 'refused' : ''}`}>
                  <div>{item.answer}</div>
                  <div className="flex-row mt-2" style={{ gap: 6 }}>
                    {item.refused ? (
                      <span className="badge badge-amber">
                        <AlertTriangle size={10} /> Guardrail Refusal
                      </span>
                    ) : (
                      <span className="badge badge-emerald">
                        <ShieldCheck size={10} /> Verified from DB ({item.source})
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
          {loading && (
            <div className="ask-entry-a">
              <div className="skeleton" style={{ width: '75%' }} />
            </div>
          )}
        </div>

        {voiceNote && (
          <div className="text-muted" style={{ fontSize: '0.74rem', marginBottom: 8 }}>
            {voiceNote}
          </div>
        )}

        <form
          className="flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            submitQuestion(question);
          }}
        >
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about this match
          </label>
          <input
            id="ask-input"
            className="input"
            type="text"
            maxLength={400}
            placeholder="e.g. Who is the top scorer?"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={loading}
          />
          <button
            type="button"
            className={`btn btn-icon ${listening ? 'listening' : ''}`}
            onClick={handleVoiceToggle}
            title="Voice Ask the match"
            aria-label={listening ? 'Stop voice input' : 'Ask using microphone'}
            aria-pressed={listening}
          >
            {listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading || !question.trim()}
            aria-label="Ask AI"
          >
            <Send size={15} />
          </button>
        </form>
      </div>
    </div>
  );
}
