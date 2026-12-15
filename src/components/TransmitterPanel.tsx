import React, { useEffect, useMemo } from 'react';
import {
  Play,
  Square,
  Repeat,
  Trash2,
  Volume2,
  Radio,
  Zap,
} from 'lucide-react';
import type { TxProgress } from '../lib/audioEngine';
import {
  buildMorseTimeline,
  formatMorseSymbols,
  textToMorseTokens,
} from '../lib/morseTable';

interface TransmitterPanelProps {
  text: string;
  onTextChange: (value: string) => void;
  wpm: number;
  onWpmChange: (wpm: number) => void;
  farnsworthEnabled: boolean;
  onFarnsworthEnabledChange: (enabled: boolean) => void;
  farnsworthWpm: number;
  onFarnsworthWpmChange: (wpm: number) => void;
  frequency: number;
  onFrequencyChange: (freq: number) => void;
  volume: number;
  onVolumeChange: (vol: number) => void;
  loop: boolean;
  onLoopChange: (loop: boolean) => void;
  txProgress: TxProgress;
  manualKeyDown: boolean;
  onTransmit: () => void;
  onStop: () => void;
  onManualKeyChange: (down: boolean) => void;
}

const PRESETS = [
  'CQ CQ DE MORSE K',
  'SOS',
  'HELLO WORLD',
  'PARIS 73',
];

export const TransmitterPanel: React.FC<TransmitterPanelProps> = ({
  text,
  onTextChange,
  wpm,
  onWpmChange,
  farnsworthEnabled,
  onFarnsworthEnabledChange,
  farnsworthWpm,
  onFarnsworthWpmChange,
  frequency,
  onFrequencyChange,
  volume,
  onVolumeChange,
  loop,
  onLoopChange,
  txProgress,
  manualKeyDown,
  onTransmit,
  onStop,
  onManualKeyChange,
}) => {
  const tokens = useMemo(() => textToMorseTokens(text), [text]);
  const estimatedSeconds = useMemo(() => {
    const tl = buildMorseTimeline(
      text,
      wpm,
      farnsworthEnabled ? Math.min(farnsworthWpm, wpm) : undefined,
    );
    return (tl.totalDurationMs / 1000).toFixed(1);
  }, [text, wpm, farnsworthEnabled, farnsworthWpm]);

  // Global Spacebar straight-key shortcut when user is not typing in an input
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      );
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditable(e.target)) {
        e.preventDefault();
        onManualKeyChange(true);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditable(e.target)) {
        e.preventDefault();
        onManualKeyChange(false);
      }
    };

    const handleBlur = () => {
      onManualKeyChange(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [onManualKeyChange]);

  const isKeyLit = txProgress.keyDown || manualKeyDown;

  return (
    <section className="panel" aria-label="Morse Transmitter">
      <div className="panel-header">
        <div className="panel-title-group">
          <span
            className={`led ${
              isKeyLit
                ? 'amber-active'
                : txProgress.transmitting
                  ? 'amber-idle'
                  : ''
            }`}
          />
          <span className="panel-tag tx">TX</span>
          <h2 className="panel-title">Speaker Transmitter</h2>
        </div>

        <div className="action-row">
          <span className="mini-pill">
            {tokens.filter((t) => !t.isSpace).length} CHARS · ~{estimatedSeconds}s
          </span>
        </div>
      </div>

      <div className="panel-body">
        <div className="preset-row">
          <span className="preset-label">Presets:</span>
          {PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="chip"
              onClick={() => onTextChange(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="textarea-wrap">
          <textarea
            className="tx-textarea"
            value={text}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder="Type message to transmit over speaker (A-Z, 0-9, punctuation)..."
            spellCheck={false}
          />
        </div>

        <div className="morse-preview" aria-label="Morse code preview">
          {tokens.length === 0 ? (
            <span className="decoded-placeholder">
              Morse symbols appear here as you type...
            </span>
          ) : (
            tokens.map((tok) => {
              if (tok.isSpace) {
                return (
                  <span key={tok.index} className="morse-word-divider">
                    /
                  </span>
                );
              }
              const isActiveToken =
                txProgress.transmitting &&
                txProgress.activeTokenIndex === tok.index;
              const code = tok.code ?? '';
              return (
                <span
                  key={tok.index}
                  className={`morse-token-chip ${isActiveToken ? 'active' : ''}`}
                >
                  <span className="morse-token-char">{tok.char}</span>
                  <span className="morse-token-symbols">
                    {code.split('').map((sym, idx) => {
                      const lit =
                        isActiveToken &&
                        txProgress.keyDown &&
                        txProgress.activeSymbolIndex === idx;
                      return (
                        <span key={idx} className={lit ? 'sym-lit' : undefined}>
                          {formatMorseSymbols(sym)}
                        </span>
                      );
                    })}
                  </span>
                </span>
              );
            })
          )}
        </div>

        {txProgress.transmitting && (
          <div className="tx-progress-track">
            <div
              className="tx-progress-fill"
              style={{ width: `${Math.round(txProgress.progress * 100)}%` }}
            />
          </div>
        )}

        <div className="action-row">
          {!txProgress.transmitting ? (
            <button
              type="button"
              className="btn btn-tx"
              onClick={onTransmit}
              disabled={tokens.length === 0}
            >
              <Play size={15} fill="currentColor" />
              Transmit Audio
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              onClick={onStop}
            >
              <Square size={14} fill="currentColor" />
              Stop TX
            </button>
          )}

          <button
            type="button"
            className={`btn btn-sm ${loop ? 'btn-toggle-active' : ''}`}
            onClick={() => onLoopChange(!loop)}
            title="Continuously repeat transmission (beacon mode)"
          >
            <Repeat size={14} />
            Beacon Loop
          </button>

          <div className="spacer" />

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onStop();
              onTextChange('');
            }}
            disabled={text.length === 0}
          >
            <Trash2 size={14} />
            Clear
          </button>
        </div>

        {/* Manual Telegraph Straight Key */}
        <div className="straight-key-box">
          <button
            type="button"
            className={`straight-key-btn ${manualKeyDown ? 'pressed' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              onManualKeyChange(true);
            }}
            onPointerUp={() => onManualKeyChange(false)}
            onPointerCancel={() => onManualKeyChange(false)}
          >
            <Zap size={16} />
            <span>HOLD TO KEY CW</span>
            <span className="kbd-hint">SPACE</span>
          </button>
        </div>

        {/* Transmitter Sliders */}
        <div className="controls-grid">
          <div className="control-field">
            <div className="control-header">
              <span>Speed</span>
              <span className="control-value">{wpm} WPM</span>
            </div>
            <input
              type="range"
              className="slider-amber"
              min={5}
              max={35}
              step={1}
              value={wpm}
              onChange={(e) => onWpmChange(Number(e.target.value))}
            />
          </div>

          <div className="control-field">
            <div className="control-header">
              <span>Tone Pitch</span>
              <span className="control-value">{frequency} Hz</span>
            </div>
            <input
              type="range"
              className="slider-amber"
              min={350}
              max={1200}
              step={10}
              value={frequency}
              onChange={(e) => onFrequencyChange(Number(e.target.value))}
            />
          </div>

          <div className="control-field">
            <div className="control-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Volume2 size={13} /> Volume
              </span>
              <span className="control-value">{Math.round(volume * 100)}%</span>
            </div>
            <input
              type="range"
              className="slider-amber"
              min={0}
              max={1}
              step={0.02}
              value={volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
            />
          </div>

          <div className="control-field">
            <div className="control-header">
              <label className="checkbox-label amber">
                <input
                  type="checkbox"
                  checked={farnsworthEnabled}
                  onChange={(e) => onFarnsworthEnabledChange(e.target.checked)}
                />
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Radio size={12} /> Farnsworth
                </span>
              </label>
              <span className="control-value">
                {farnsworthEnabled ? `${Math.min(farnsworthWpm, wpm)} eff` : 'OFF'}
              </span>
            </div>
            <input
              type="range"
              className="slider-amber"
              min={5}
              max={Math.max(5, wpm)}
              step={1}
              disabled={!farnsworthEnabled}
              value={Math.min(farnsworthWpm, wpm)}
              onChange={(e) => onFarnsworthWpmChange(Number(e.target.value))}
            />
          </div>
        </div>
      </div>
    </section>
  );
};
