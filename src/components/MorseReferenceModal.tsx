import React, { useEffect } from 'react';
import { Volume2, X } from 'lucide-react';
import { formatMorseSymbols, MORSE_ENTRIES } from '../lib/morseTable';

interface MorseReferenceModalProps {
  open: boolean;
  onClose: () => void;
  onAuditionChar: (char: string) => void;
}

export const MorseReferenceModal: React.FC<MorseReferenceModalProps> = ({
  open,
  onClose,
  onAuditionChar,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const letters = MORSE_ENTRIES.filter((e) => e.category === 'letter');
  const digits = MORSE_ENTRIES.filter((e) => e.category === 'digit');
  const punctuation = MORSE_ENTRIES.filter((e) => e.category === 'punctuation');

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="International Morse Code Reference"
      onClick={onClose}
    >
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div className="panel-title-group">
            <span className="panel-tag tx">ITU</span>
            <h2 className="panel-title">International Morse Reference</h2>
            <span className="mini-pill" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Volume2 size={11} /> Click any key to audition
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close reference"
          >
            <X size={15} />
            Close
          </button>
        </div>

        <div className="modal-body">
          <div>
            <h3 className="ref-section-title">Letters (A–Z)</h3>
            <div className="ref-grid">
              {letters.map((entry) => (
                <button
                  key={entry.char}
                  type="button"
                  className="ref-card"
                  onClick={() => onAuditionChar(entry.char)}
                >
                  <span className="ref-card-char">{entry.char}</span>
                  <span className="ref-card-code">
                    {formatMorseSymbols(entry.code)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="ref-section-title">Digits (0–9)</h3>
            <div className="ref-grid">
              {digits.map((entry) => (
                <button
                  key={entry.char}
                  type="button"
                  className="ref-card"
                  onClick={() => onAuditionChar(entry.char)}
                >
                  <span className="ref-card-char">{entry.char}</span>
                  <span className="ref-card-code">
                    {formatMorseSymbols(entry.code)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="ref-section-title">Punctuation</h3>
            <div className="ref-grid">
              {punctuation.map((entry) => (
                <button
                  key={entry.char}
                  type="button"
                  className="ref-card"
                  onClick={() => onAuditionChar(entry.char)}
                  title={entry.label}
                >
                  <span className="ref-card-char">{entry.char}</span>
                  <span className="ref-card-code">
                    {formatMorseSymbols(entry.code)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
