// Q&A outline (v0.2.24): one item per user turn in the current chat,
// in order. Clicking an item scrolls that Q&A into view in the message
// list, highlights it briefly, and shows that turn's activity trace.
// All code, comments, log messages and docs in this project are English only.
import type { OutlineTurn } from '../../../main/chat-trace.js';

interface OutlinePanelProps {
  turns: OutlineTurn[];
  activeTurnId: string | null;
  selectedTurnId: string | null;
  onSelect: (turn: OutlineTurn) => void;
  onClose: () => void;
}

export default function OutlinePanel({ turns, activeTurnId, selectedTurnId, onSelect, onClose }: OutlinePanelProps) {
  return (
    <aside className="chat-outline" aria-label="Questions in this chat">
      <div className="panel-header">
        <span className="panel-title">Outline</span>
        <span className="panel-count">
          {turns.length} {turns.length === 1 ? 'question' : 'questions'}
        </span>
        <button className="icon-btn" onClick={onClose} aria-label="Hide outline" title="Hide outline">
          ×
        </button>
      </div>
      {turns.length === 0 ? (
        <p className="panel-empty">No questions yet. Ask something and it will show up here.</p>
      ) : (
        <ol className="outline-list">
          {turns.map((turn) => (
            <li key={turn.userMessageId}>
              <button
                className={`outline-item${turn.userMessageId === activeTurnId ? ' active' : ''}${
                  turn.userMessageId === selectedTurnId ? ' selected' : ''
                }`}
                onClick={() => onSelect(turn)}
                title={turn.question}
              >
                <span className="outline-index">{turn.index + 1}</span>
                <span className="outline-question">{turn.question}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
