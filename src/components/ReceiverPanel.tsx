import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Cable,
  Copy,
  Check,
  Trash2,
  RotateCcw,
  AlertCircle,
  Radio,
} from 'lucide-react';
import type { RxTelemetry } from '../lib/audioEngine';
import { formatMorseSymbols } from '../lib/morseTable';

interface ReceiverPanelProps {
  telemetry: RxTelemetry;
  inputMode: 'mic' | 'loopback';
  onInputModeChange: (mode: 'mic' | 'loopback') => void;
  devices: MediaDeviceInfo[];
  selectedDeviceId: string;
  onDeviceChange: (deviceId: string) => void;
  rawMicMode: boolean;
  rxError: string | null;
  targetFreq: number;
  onTargetFreqChange: (freq: number) => void;
  autoTune: boolean;
  onAutoTuneChange: (enabled: boolean) => void;
  snrThresholdDb: number;
  onSnrThresholdChange: (db: number) => void;
  autoWpm: boolean;
  onAutoWpmChange: (enabled: boolean) => void;
  manualWpm: number;
  onManualWpmChange: (wpm: number) => void;
  suppressRxDuringTx: boolean;
  onSuppressRxDuringTxChange: (suppress: boolean) => void;
  farnsworthRx: boolean;
  onFarnsworthRxChange: (enabled: boolean) => void;
  onStartRx: () => void;
  onStopRx: () => void;
  onClearText: () => void;
  onResetTiming: () => void;
}

const S_METER_SEGMENTS = 14;

export const ReceiverPanel: React.FC<ReceiverPanelProps> = ({
  telemetry,
  inputMode,
  onInputModeChange,
  devices,
  selectedDeviceId,
  onDeviceChange,
  rawMicMode,
  rxError,
  targetFreq,
  onTargetFreqChange,
  autoTune,
  onAutoTuneChange,
  snrThresholdDb,
  onSnrThresholdChange,
  autoWpm,
  onAutoWpmChange,
  manualWpm,
  onManualWpmChange,
  suppressRxDuringTx,
  onSuppressRxDuringTxChange,
  farnsworthRx,
  onFarnsworthRxChange,
  onStartRx,
  onStopRx,
  onClearText,
  onResetTiming,
}) => {
  const [copied, setCopied] = useState(false);
  const terminalRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll decoded terminal as new characters arrive
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [telemetry.decoder.decodedText, telemetry.decoder.currentSymbols]);

  const handleCopy = async () => {
    const txt = telemetry.decoder.decodedText.trim();
    if (!txt) return;
    try {
      await navigator.clipboard.writeText(txt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors on non-secure origins
    }
  };

  const litSegments = telemetry.active
    ? Math.max(
        0,
        Math.min(
          S_METER_SEGMENTS,
          Math.round((Math.max(0, telemetry.snrDb) / 30) * S_METER_SEGMENTS),
        ),
      )
    : 0;

  return (
    <section className="panel" aria-label="Morse Receiver">
      <div className="panel-header">
        <div className="panel-title-group">
          <span
            className={`led ${
              telemetry.toneActive
                ? 'emerald-active'
                : telemetry.active
                  ? 'emerald-idle'
                  : ''
            }`}
          />
          <span className="panel-tag rx">RX</span>
          <h2 className="panel-title">Microphone Decoder</h2>
        </div>

        <div className="segmented" role="group" aria-label="Receiver Input Source">
          <button
            type="button"
            className={inputMode === 'mic' ? 'active' : ''}
            onClick={() => onInputModeChange('mic')}
            title="Listen to acoustic Morse via microphone"
          >
            <Mic size={13} />
            Microphone
          </button>
          <button
            type="button"
            className={inputMode === 'loopback' ? 'active' : ''}
            onClick={() => onInputModeChange('loopback')}
            title="Route speaker transmitter directly into decoder for silent self-test"
          >
            <Cable size={13} />
            Loopback
          </button>
        </div>
      </div>

      <div className="panel-body">
        <div className="action-row">
          {!telemetry.active ? (
            <button
              type="button"
              className="btn btn-rx"
              onClick={onStartRx}
            >
              {inputMode === 'mic' ? <Mic size={15} /> : <Radio size={15} />}
              {inputMode === 'mic' ? 'Start Microphone RX' : 'Start Loopback RX'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              onClick={onStopRx}
            >
              <MicOff size={15} />
              Stop Listening
            </button>
          )}

          {telemetry.active && inputMode === 'mic' && rawMicMode && (
            <span
              className="mini-pill locked"
              title="Browser echo cancellation, noise suppression, and AGC disabled for clean CW tone capture"
            >
              RAW MIC
            </span>
          )}

          <div className="spacer" />

          {inputMode === 'mic' && devices.length > 1 && (
            <select
              className="select-input"
              style={{ maxWidth: 210 }}
              value={selectedDeviceId}
              onChange={(e) => onDeviceChange(e.target.value)}
              aria-label="Select microphone input"
            >
              <option value="">Default Microphone</option>
              {devices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Microphone ${i + 1}`}
                </option>
              ))}
            </select>
          )}
        </div>

        {rxError && (
          <div className="error-banner" role="alert">
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span>{rxError}</span>
          </div>
        )}

        {/* Live Telemetry Strip */}
        <div className="telemetry-strip">
          <div className="telemetry-cell">
            <div className="telemetry-label">
              <span>NARROWBAND SNR</span>
              <span>{telemetry.active ? `${telemetry.snrDb.toFixed(1)} dB` : '--'}</span>
            </div>
            <div className="s-meter-bar" aria-label="Signal SNR meter">
              {Array.from({ length: S_METER_SEGMENTS }).map((_, i) => {
                const lit = i < litSegments;
                const cls = !lit
                  ? ''
                  : i >= 11
                    ? 'lit-high'
                    : i >= 6
                      ? 'lit-mid'
                      : 'lit-low';
                return <div key={i} className={`s-meter-seg ${cls}`} />;
              })}
            </div>
          </div>

          <div className="telemetry-cell">
            <div className="telemetry-label">
              <span>CARRIER</span>
              <span className={`mini-pill ${telemetry.carrierLocked ? 'locked' : ''}`}>
                {autoTune ? 'AUTO' : 'FIXED'}
              </span>
            </div>
            <div className="telemetry-value">
              {targetFreq}
              <span className="telemetry-unit">Hz</span>
            </div>
          </div>

          <div className="telemetry-cell">
            <div className="telemetry-label">
              <span>DECODE SPEED</span>
              <span className="mini-pill">{autoWpm ? 'AUTO' : 'LOCK'}</span>
            </div>
            <div className="telemetry-value">
              {telemetry.decoder.estimatedWpm.toFixed(1)}
              <span className="telemetry-unit">WPM</span>
            </div>
          </div>
        </div>

        {/* Decoded Output Console */}
        <div className="decoded-terminal" ref={terminalRef}>
          <div className="decoded-text" aria-live="polite">
            {telemetry.decoder.decodedText ? (
              <>
                {telemetry.decoder.decodedText}
                {telemetry.active && <span className="terminal-cursor" />}
              </>
            ) : (
              <span className="decoded-placeholder">
                {telemetry.active
                  ? inputMode === 'mic'
                    ? 'Listening via microphone... Play Morse audio nearby or press Transmit on the left panel to test speaker-to-mic decoding.'
                    : 'Loopback active... Press Transmit or hold the Straight Key to decode directly.'
                  : 'Decoded Morse text will stream here in real time.'}
              </span>
            )}
          </div>

          <div className="live-symbol-bar">
            <div className="symbol-buffer-pill">
              <span style={{ color: 'var(--text-muted)', fontSize: '0.66rem' }}>
                SYM
              </span>
              <span style={{ fontWeight: 700, letterSpacing: '0.1em' }}>
                {telemetry.decoder.currentSymbols
                  ? formatMorseSymbols(telemetry.decoder.currentSymbols)
                  : '—'}
              </span>
              {telemetry.decoder.candidateChar && (
                <span style={{ color: '#fff', fontWeight: 700 }}>
                  → {telemetry.decoder.candidateChar}
                </span>
              )}
            </div>

            <div className="action-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleCopy}
                disabled={!telemetry.decoder.decodedText.trim()}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onResetTiming}
                title="Reset adaptive WPM speed tracker"
              >
                <RotateCcw size={13} />
                Re-sync
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={onClearText}
                disabled={!telemetry.decoder.decodedText && !telemetry.decoder.currentSymbols}
              >
                <Trash2 size={13} />
                Clear
              </button>
            </div>
          </div>
        </div>

        {/* DSP & Decoder Controls */}
        <div className="controls-grid">
          <div className="control-field">
            <div className="control-header">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={autoTune}
                  onChange={(e) => onAutoTuneChange(e.target.checked)}
                />
                <span>Auto-Tune Carrier</span>
              </label>
              <span className="control-value">{targetFreq} Hz</span>
            </div>
            <input
              type="range"
              className="slider-emerald"
              min={300}
              max={1800}
              step={5}
              value={targetFreq}
              onChange={(e) => {
                if (autoTune) onAutoTuneChange(false);
                onTargetFreqChange(Number(e.target.value));
              }}
            />
          </div>

          <div className="control-field">
            <div className="control-header">
              <span>Squelch (SNR Gate)</span>
              <span className="control-value">{snrThresholdDb} dB</span>
            </div>
            <input
              type="range"
              className="slider-emerald"
              min={4}
              max={24}
              step={1}
              value={snrThresholdDb}
              onChange={(e) => onSnrThresholdChange(Number(e.target.value))}
            />
          </div>

          <div className="control-field">
            <div className="control-header">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={autoWpm}
                  onChange={(e) => onAutoWpmChange(e.target.checked)}
                />
                <span>Auto-WPM Track</span>
              </label>
              <span className="control-value">
                {autoWpm ? `~${telemetry.decoder.estimatedWpm.toFixed(0)}` : manualWpm} WPM
              </span>
            </div>
            <input
              type="range"
              className="slider-emerald"
              min={5}
              max={40}
              step={1}
              disabled={autoWpm}
              value={manualWpm}
              onChange={(e) => onManualWpmChange(Number(e.target.value))}
            />
          </div>

          <div className="control-field" style={{ justifyContent: 'center', gap: 8 }}>
            <label
              className="checkbox-label"
              title="Enable when communicating between two devices so the mic ignores your own speaker transmissions"
            >
              <input
                type="checkbox"
                checked={suppressRxDuringTx}
                onChange={(e) => onSuppressRxDuringTxChange(e.target.checked)}
              />
              <span>Mute RX during TX</span>
            </label>
            <label
              className="checkbox-label"
              title="Widen word-gap threshold when decoding Farnsworth-spaced transmissions"
            >
              <input
                type="checkbox"
                checked={farnsworthRx}
                onChange={(e) => onFarnsworthRxChange(e.target.checked)}
              />
              <span>Farnsworth RX gaps</span>
            </label>
          </div>
        </div>

        <div className="hint-banner">
          <strong>Tip:</strong> For same-device acoustic testing, enable{' '}
          <strong>Microphone</strong>, keep <em>Mute RX during TX</em> unchecked,
          and click <strong>Transmit Audio</strong> — the Goertzel narrowband DSP
          isolates the CW tone from room noise and reverb.
        </div>
      </div>
    </section>
  );
};
