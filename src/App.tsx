import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Radio } from 'lucide-react';
import { MorseReferenceModal } from './components/MorseReferenceModal';
import { ReceiverPanel } from './components/ReceiverPanel';
import { SignalVisualizer } from './components/SignalVisualizer';
import { TransmitterPanel } from './components/TransmitterPanel';
import {
  MorseAudioEngine,
  type RxTelemetry,
  type TxProgress,
} from './lib/audioEngine';

const INITIAL_TX_PROGRESS: TxProgress = {
  transmitting: false,
  keyDown: false,
  activeTokenIndex: -1,
  activeSymbolIndex: -1,
  progress: 0,
};

const INITIAL_RX_TELEMETRY: RxTelemetry = {
  active: false,
  inputMode: 'mic',
  sampleRate: 48000,
  fftSize: 2048,
  targetFreq: 700,
  detectedPeakFreq: 700,
  snrDb: 0,
  signalDbfs: -90,
  noiseDbfs: -90,
  toneActive: false,
  carrierLocked: false,
  decoder: {
    decodedText: '',
    currentSymbols: '',
    candidateChar: '',
    estimatedWpm: 16,
    dotMs: 75,
    dashMs: 225,
    reverbBiasMs: 0,
    toneActive: false,
  },
};

export const App: React.FC = () => {
  // TX state
  const [txText, setTxText] = useState('CQ CQ DE MORSE K');
  const [txWpm, setTxWpm] = useState(16);
  const [farnsworthEnabled, setFarnsworthEnabled] = useState(false);
  const [farnsworthWpm, setFarnsworthWpm] = useState(12);
  const [txFreq, setTxFreq] = useState(700);
  const [txVolume, setTxVolume] = useState(0.5);
  const [txLoop, setTxLoop] = useState(false);
  const [txProgress, setTxProgress] = useState<TxProgress>(INITIAL_TX_PROGRESS);
  const [manualKeyDown, setManualKeyDown] = useState(false);

  // RX state
  const [rxInputMode, setRxInputMode] = useState<'mic' | 'loopback'>('mic');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [rawMicMode, setRawMicMode] = useState(false);
  const [rxError, setRxError] = useState<string | null>(null);
  const [targetFreq, setTargetFreq] = useState(700);
  const [autoTune, setAutoTune] = useState(true);
  const [snrThresholdDb, setSnrThresholdDb] = useState(10);
  const [autoWpm, setAutoWpm] = useState(true);
  const [manualWpm, setManualWpm] = useState(16);
  const [suppressRxDuringTx, setSuppressRxDuringTx] = useState(false);
  const [farnsworthRx, setFarnsworthRx] = useState(false);
  const [rxTelemetry, setRxTelemetry] =
    useState<RxTelemetry>(INITIAL_RX_TELEMETRY);

  // Reference modal
  const [refOpen, setRefOpen] = useState(false);

  // Persistent Audio Engine
  const engineRef = useRef<MorseAudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new MorseAudioEngine({
      onTxProgress: (p) => setTxProgress(p),
      onRxUpdate: (t) => setRxTelemetry(t),
      onAutoTuneFreqChange: (f) => setTargetFreq(f),
    });
  }
  const engine = engineRef.current;

  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  // Sync live parameters to audio engine
  useEffect(() => {
    engine.setTxFrequency(txFreq);
  }, [engine, txFreq]);

  useEffect(() => {
    engine.setTxVolume(txVolume);
  }, [engine, txVolume]);

  useEffect(() => {
    engine.updateDspConfig({
      targetFreq,
      snrThresholdDb,
    });
  }, [engine, targetFreq, snrThresholdDb]);

  useEffect(() => {
    engine.setAutoTune(autoTune);
  }, [engine, autoTune]);

  useEffect(() => {
    engine.updateDecoderConfig({
      autoWpm,
      manualWpm,
      farnsworthSpacing: farnsworthRx,
    });
  }, [engine, autoWpm, manualWpm, farnsworthRx]);

  useEffect(() => {
    engine.setSuppressRxDuringTx(suppressRxDuringTx);
  }, [engine, suppressRxDuringTx]);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await MorseAudioEngine.getAudioInputDevices();
      setDevices(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
  }, [refreshDevices]);

  const handleStartRx = useCallback(
    async (
      overrideMode?: 'mic' | 'loopback',
      overrideDeviceId?: string,
    ) => {
      const mode = overrideMode ?? rxInputMode;
      const devId = overrideDeviceId ?? selectedDeviceId;
      setRxError(null);
      try {
        const res = await engine.startReceiver({
          mode,
          deviceId: devId || undefined,
        });
        setRawMicMode(res.rawMicConstraintsApplied);
        if (mode === 'mic') {
          void refreshDevices();
        }
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Could not start microphone receiver.';
        setRxError(
          message.includes('Permission') || message.includes('NotAllowed')
            ? 'Microphone permission was denied. Allow microphone access in your browser or switch to Loopback mode to test.'
            : message,
        );
      }
    },
    [engine, rxInputMode, selectedDeviceId, refreshDevices],
  );

  const handleStopRx = useCallback(() => {
    engine.stopReceiver();
    setRxError(null);
  }, [engine]);

  const handleInputModeChange = useCallback(
    (mode: 'mic' | 'loopback') => {
      setRxInputMode(mode);
      setRxError(null);
      if (rxTelemetry.active) {
        void handleStartRx(mode);
      }
    },
    [rxTelemetry.active, handleStartRx],
  );

  const handleDeviceChange = useCallback(
    (deviceId: string) => {
      setSelectedDeviceId(deviceId);
      if (rxTelemetry.active && rxInputMode === 'mic') {
        void handleStartRx('mic', deviceId);
      }
    },
    [rxTelemetry.active, rxInputMode, handleStartRx],
  );

  const handleTransmit = useCallback(() => {
    void engine.transmitText(txText, {
      wpm: txWpm,
      farnsworthWpm: farnsworthEnabled
        ? Math.min(farnsworthWpm, txWpm)
        : undefined,
      frequency: txFreq,
      volume: txVolume,
      loop: txLoop,
    });
  }, [
    engine,
    txText,
    txWpm,
    farnsworthEnabled,
    farnsworthWpm,
    txFreq,
    txVolume,
    txLoop,
  ]);

  const handleStopTx = useCallback(() => {
    engine.stopTransmit();
  }, [engine]);

  const handleManualKeyChange = useCallback(
    (down: boolean) => {
      setManualKeyDown(down);
      void engine.setManualKey(down);
    },
    [engine],
  );

  const handleSelectSpectrumFreq = useCallback((freq: number) => {
    setAutoTune(false);
    setTargetFreq(freq);
  }, []);

  const isTxLit = useMemo(
    () => txProgress.keyDown || manualKeyDown,
    [txProgress.keyDown, manualKeyDown],
  );

  return (
    <div className="app-shell">
      {/* Top Transceiver Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <span className="dot" />
            <span className="dash" />
            <span className="dot-rx" />
          </div>
          <div className="brand-title">
            <h1>
              MORSE <span className="brand-badge">CW-TRX</span>
            </h1>
            <span className="brand-subtitle">
              Acoustic Speaker Transmitter &amp; Narrowband Microphone Decoder
            </span>
          </div>
        </div>

        <div className="topbar-meta">
          <span
            className={`status-pill ${txProgress.transmitting || manualKeyDown ? 'tx-on' : ''}`}
          >
            <span
              className={`led ${
                isTxLit
                  ? 'amber-active'
                  : txProgress.transmitting
                    ? 'amber-idle'
                    : ''
              }`}
            />
            TX {txFreq} Hz · {txWpm} WPM
          </span>

          <span className={`status-pill ${rxTelemetry.active ? 'rx-on' : ''}`}>
            <span
              className={`led ${
                rxTelemetry.toneActive
                  ? 'emerald-active'
                  : rxTelemetry.active
                    ? 'emerald-idle'
                    : ''
              }`}
            />
            RX{' '}
            {rxTelemetry.active
              ? `${rxTelemetry.inputMode === 'mic' ? 'MIC' : 'LOOP'} · ${targetFreq} Hz`
              : 'OFF'}
          </span>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setRefOpen(true)}
          >
            <BookOpen size={14} />
            Morse Chart
          </button>
        </div>
      </header>

      {/* Live Spectrum & Keying Envelope Analyzer */}
      <SignalVisualizer
        engine={engine}
        telemetry={rxTelemetry}
        snrThresholdDb={snrThresholdDb}
        autoTune={autoTune}
        onSelectFreq={handleSelectSpectrumFreq}
      />

      {/* Split Transceiver Console */}
      <main className="console-grid">
        <TransmitterPanel
          text={txText}
          onTextChange={setTxText}
          wpm={txWpm}
          onWpmChange={setTxWpm}
          farnsworthEnabled={farnsworthEnabled}
          onFarnsworthEnabledChange={setFarnsworthEnabled}
          farnsworthWpm={farnsworthWpm}
          onFarnsworthWpmChange={setFarnsworthWpm}
          frequency={txFreq}
          onFrequencyChange={setTxFreq}
          volume={txVolume}
          onVolumeChange={setTxVolume}
          loop={txLoop}
          onLoopChange={setTxLoop}
          txProgress={txProgress}
          manualKeyDown={manualKeyDown}
          onTransmit={handleTransmit}
          onStop={handleStopTx}
          onManualKeyChange={handleManualKeyChange}
        />

        <ReceiverPanel
          telemetry={rxTelemetry}
          inputMode={rxInputMode}
          onInputModeChange={handleInputModeChange}
          devices={devices}
          selectedDeviceId={selectedDeviceId}
          onDeviceChange={handleDeviceChange}
          rawMicMode={rawMicMode}
          rxError={rxError}
          targetFreq={targetFreq}
          onTargetFreqChange={setTargetFreq}
          autoTune={autoTune}
          onAutoTuneChange={setAutoTune}
          snrThresholdDb={snrThresholdDb}
          onSnrThresholdChange={setSnrThresholdDb}
          autoWpm={autoWpm}
          onAutoWpmChange={setAutoWpm}
          manualWpm={manualWpm}
          onManualWpmChange={setManualWpm}
          suppressRxDuringTx={suppressRxDuringTx}
          onSuppressRxDuringTxChange={setSuppressRxDuringTx}
          farnsworthRx={farnsworthRx}
          onFarnsworthRxChange={setFarnsworthRx}
          onStartRx={() => void handleStartRx()}
          onStopRx={handleStopRx}
          onClearText={() => engine.clearDecodedText()}
          onResetTiming={() => engine.resetDecoderTiming()}
        />
      </main>

      <footer className="footer-bar">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Radio size={13} />
          ITU-R M.1677-1 · PARIS Timing (<code>1 dot = 1200 / WPM ms</code>) ·
          Hann-Windowed Goertzel DSP
        </span>
        <span>
          Hold <code>SPACE</code> anywhere to key straight CW · Click spectrum to
          manual-tune
        </span>
      </footer>

      <MorseReferenceModal
        open={refOpen}
        onClose={() => setRefOpen(false)}
        onAuditionChar={(ch) => void engine.playCharPreview(ch, txWpm)}
      />
    </div>
  );
};

export default App;
