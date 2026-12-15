import {
  AdaptiveMorseDecoder,
  type DecodedSymbolEvent,
  type DecoderConfig,
  type DecoderSnapshot,
} from './adaptiveDecoder';
import {
  findCarrierPeakFromFft,
  NarrowbandToneDetector,
  type DspConfig,
} from './dspDetector';
import { buildMorseTimeline, type MorseTimeline } from './morseTable';

export interface TxOptions {
  wpm: number;
  farnsworthWpm?: number;
  frequency: number;
  volume: number; // 0..1
  loop?: boolean;
}

export interface TxProgress {
  transmitting: boolean;
  keyDown: boolean;
  activeTokenIndex: number;
  activeSymbolIndex: number;
  progress: number; // 0..1
}

export interface EnvelopeSample {
  snrDb: number;
  signalDbfs: number;
  toneActive: boolean;
  thresholdDb: number;
}

export interface RxTelemetry {
  active: boolean;
  inputMode: 'mic' | 'loopback';
  sampleRate: number;
  fftSize: number;
  targetFreq: number;
  detectedPeakFreq: number;
  snrDb: number;
  signalDbfs: number;
  noiseDbfs: number;
  toneActive: boolean;
  carrierLocked: boolean;
  decoder: DecoderSnapshot;
}

const WORKLET_CODE = `
class MorseCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(256);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];
    for (let i = 0; i < ch.length; i++) {
      this._buf[this._offset++] = ch[i];
      if (this._offset >= 256) {
        const out = this._buf;
        this.port.postMessage(out, [out.buffer]);
        this._buf = new Float32Array(256);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('morse-capture-processor', MorseCaptureProcessor);
`;

export class MorseAudioEngine {
  private ctx: AudioContext | null = null;
  private workletLoaded = false;

  // TX nodes
  private txOsc: OscillatorNode | null = null;
  private txKeyGain: GainNode | null = null;
  private txMasterGain: GainNode | null = null;
  private txLoopbackGain: GainNode | null = null;
  private txFreq = 700;
  private txVolume = 0.45;
  private manualKeyDown = false;
  private txActive = false;
  private txStopTimer: number | null = null;
  private txRafId: number | null = null;
  private txTimeline: MorseTimeline | null = null;
  private txStartAudioTime = 0;
  private txLoop = false;
  private txCurrentText = '';
  private txCurrentOptions: TxOptions | null = null;

  // RX nodes
  private rxActive = false;
  private rxInputMode: 'mic' | 'loopback' = 'mic';
  private rxStream: MediaStream | null = null;
  private rxSource: MediaStreamAudioSourceNode | null = null;
  private rxHighPass: BiquadFilterNode | null = null;
  private rxAnalyser: AnalyserNode | null = null;
  private rxWorklet: AudioWorkletNode | null = null;
  private rxScriptNode: ScriptProcessorNode | null = null;
  private rxSilentSink: GainNode | null = null;
  private rxFftBuffer: Float32Array<ArrayBuffer> = new Float32Array(1024);
  private rxTickTimer: number | null = null;

  private detector: NarrowbandToneDetector | null = null;
  private decoder: AdaptiveMorseDecoder;

  private dspConfig: DspConfig = {
    targetFreq: 700,
    snrThresholdDb: 10,
    hysteresisDb: 3.5,
    minSignalDbfs: -64,
    reverbDropDb: 7.5,
    debounceFrames: 2,
  };

  private autoTune = true;
  private suppressRxDuringTx = false;
  private autoTuneLockStreak = 0;
  private autoTuneCandidateFreq = 700;

  // Telemetry & visualization buffers
  public readonly envelopeHistory: EnvelopeSample[] = [];
  private readonly maxEnvelopeHistory = 320;
  private latestSnrDb = 0;
  private latestSignalDbfs = -90;
  private latestNoiseDbfs = -90;
  private latestToneActive = false;
  private latestPeakFreq = 700;
  private latestCarrierLocked = false;
  private rxTimeBaseMs = 0;

  // Callbacks
  private onTxProgress?: (progress: TxProgress) => void;
  private onRxUpdate?: (telemetry: RxTelemetry) => void;
  private onDecodedEvent?: (event: DecodedSymbolEvent) => void;
  private onAutoTuneFreqChange?: (freq: number) => void;

  constructor(callbacks?: {
    onTxProgress?: (progress: TxProgress) => void;
    onRxUpdate?: (telemetry: RxTelemetry) => void;
    onDecodedEvent?: (event: DecodedSymbolEvent) => void;
    onAutoTuneFreqChange?: (freq: number) => void;
  }) {
    this.onTxProgress = callbacks?.onTxProgress;
    this.onRxUpdate = callbacks?.onRxUpdate;
    this.onDecodedEvent = callbacks?.onDecodedEvent;
    this.onAutoTuneFreqChange = callbacks?.onAutoTuneFreqChange;

    this.decoder = new AdaptiveMorseDecoder({}, (ev) => {
      this.onDecodedEvent?.(ev);
    });
  }

  private async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.ensureTxGraph(this.ctx);
    return this.ctx;
  }

  private ensureTxGraph(ctx: AudioContext): void {
    if (this.txOsc && this.txKeyGain && this.txMasterGain && this.txLoopbackGain) {
      return;
    }

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(this.txFreq, ctx.currentTime);

    const keyGain = ctx.createGain();
    keyGain.gain.setValueAtTime(0, ctx.currentTime);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.txVolume, ctx.currentTime);

    const loopbackGain = ctx.createGain();
    loopbackGain.gain.setValueAtTime(
      this.rxActive && this.rxInputMode === 'loopback' ? 0.65 : 0,
      ctx.currentTime,
    );

    osc.connect(keyGain);
    keyGain.connect(masterGain);
    masterGain.connect(ctx.destination);

    // Loopback feed (before master speaker volume or scaled cleanly)
    keyGain.connect(loopbackGain);

    osc.start();

    this.txOsc = osc;
    this.txKeyGain = keyGain;
    this.txMasterGain = masterGain;
    this.txLoopbackGain = loopbackGain;
  }

  public setTxFrequency(freq: number): void {
    this.txFreq = Math.max(250, Math.min(1800, freq));
    if (this.ctx && this.txOsc) {
      this.txOsc.frequency.setTargetAtTime(this.txFreq, this.ctx.currentTime, 0.01);
    }
  }

  public setTxVolume(volume: number): void {
    this.txVolume = Math.max(0, Math.min(1, volume));
    if (this.ctx && this.txMasterGain) {
      this.txMasterGain.gain.setTargetAtTime(
        this.txVolume,
        this.ctx.currentTime,
        0.015,
      );
    }
  }

  public setSuppressRxDuringTx(suppress: boolean): void {
    this.suppressRxDuringTx = suppress;
  }

  /**
   * Manual straight key control (mouse, touch, or Spacebar).
   */
  public async setManualKey(down: boolean): Promise<void> {
    if (down === this.manualKeyDown) return;
    const ctx = await this.ensureContext();
    if (!this.txKeyGain) return;

    // Stop any automated playback if user grabs the straight key
    if (down && this.txActive) {
      this.stopTransmit();
    }

    this.manualKeyDown = down;
    const now = ctx.currentTime;
    const ramp = 0.005; // 5ms clickless CW keying envelope
    this.txKeyGain.gain.cancelScheduledValues(now);
    this.txKeyGain.gain.setValueAtTime(this.txKeyGain.gain.value, now);
    this.txKeyGain.gain.linearRampToValueAtTime(down ? 1.0 : 0.0, now + ramp);

    this.onTxProgress?.({
      transmitting: false,
      keyDown: down,
      activeTokenIndex: -1,
      activeSymbolIndex: -1,
      progress: 0,
    });
  }

  /**
   * Play a short single-character Morse preview (for the reference sheet).
   */
  public async playCharPreview(char: string, wpm = 16): Promise<void> {
    await this.transmitText(char, {
      wpm,
      frequency: this.txFreq,
      volume: this.txVolume,
      loop: false,
    });
  }

  /**
   * Transmit text as click-free Web Audio Morse code.
   */
  public async transmitText(text: string, options: TxOptions): Promise<void> {
    const timeline = buildMorseTimeline(text, options.wpm, options.farnsworthWpm);
    if (timeline.pulses.length === 0) return;

    const ctx = await this.ensureContext();
    this.stopTransmit();

    this.setTxFrequency(options.frequency);
    this.setTxVolume(options.volume);

    if (!this.txKeyGain) return;

    this.txActive = true;
    this.txTimeline = timeline;
    this.txLoop = Boolean(options.loop);
    this.txCurrentText = text;
    this.txCurrentOptions = options;

    const leadInSec = 0.04;
    const startTime = ctx.currentTime + leadInSec;
    this.txStartAudioTime = startTime;

    const gain = this.txKeyGain.gain;
    gain.cancelScheduledValues(ctx.currentTime);
    gain.setValueAtTime(0, ctx.currentTime);

    // Clickless 5ms ramp clamped to at most 20% of pulse duration
    for (const p of timeline.pulses) {
      const t0 = startTime + p.startMs / 1000;
      const t1 = startTime + p.endMs / 1000;
      const ramp = Math.min(0.005, (t1 - t0) * 0.22);

      gain.setValueAtTime(0, t0);
      gain.linearRampToValueAtTime(1.0, t0 + ramp);
      gain.setValueAtTime(1.0, Math.max(t0 + ramp, t1 - ramp));
      gain.linearRampToValueAtTime(0, t1);
    }

    const totalMs = timeline.totalDurationMs + leadInSec * 1000 + 80;
    this.txStopTimer = window.setTimeout(() => {
      if (!this.txActive) return;
      if (this.txLoop && this.txCurrentOptions) {
        // Add a clean word-space pause before repeating
        const pauseMs = Math.max(400, timeline.charGapUnitMs * 7);
        this.txStopTimer = window.setTimeout(() => {
          if (this.txActive && this.txCurrentOptions) {
            void this.transmitText(this.txCurrentText, this.txCurrentOptions);
          }
        }, pauseMs);
      } else {
        this.stopTransmit();
      }
    }, totalMs);

    this.startTxProgressLoop();
  }

  private startTxProgressLoop(): void {
    const step = () => {
      if (!this.txActive || !this.ctx || !this.txTimeline) return;

      const elapsedMs = (this.ctx.currentTime - this.txStartAudioTime) * 1000;
      const totalMs = Math.max(1, this.txTimeline.totalDurationMs);
      const progress = Math.max(0, Math.min(1, elapsedMs / totalMs));

      let keyDown = false;
      let activeTokenIndex = -1;
      let activeSymbolIndex = -1;

      for (const p of this.txTimeline.pulses) {
        if (elapsedMs >= p.startMs && elapsedMs <= p.endMs) {
          keyDown = true;
          activeTokenIndex = p.tokenIndex;
          activeSymbolIndex = p.symbolIndex;
          break;
        }
        if (elapsedMs >= p.startMs) {
          activeTokenIndex = p.tokenIndex;
        }
      }

      this.onTxProgress?.({
        transmitting: true,
        keyDown,
        activeTokenIndex,
        activeSymbolIndex,
        progress,
      });

      this.txRafId = requestAnimationFrame(step);
    };

    this.txRafId = requestAnimationFrame(step);
  }

  public stopTransmit(): void {
    this.txActive = false;
    this.txLoop = false;
    this.txTimeline = null;

    if (this.txStopTimer !== null) {
      clearTimeout(this.txStopTimer);
      this.txStopTimer = null;
    }
    if (this.txRafId !== null) {
      cancelAnimationFrame(this.txRafId);
      this.txRafId = null;
    }
    if (this.ctx && this.txKeyGain && !this.manualKeyDown) {
      const now = this.ctx.currentTime;
      this.txKeyGain.gain.cancelScheduledValues(now);
      this.txKeyGain.gain.setValueAtTime(this.txKeyGain.gain.value, now);
      this.txKeyGain.gain.linearRampToValueAtTime(0, now + 0.006);
    }

    this.onTxProgress?.({
      transmitting: false,
      keyDown: this.manualKeyDown,
      activeTokenIndex: -1,
      activeSymbolIndex: -1,
      progress: 0,
    });
  }

  // ==================== RECEIVER (MIC / LOOPBACK) ====================

  public static async getAudioInputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audioinput');
  }

  public async startReceiver(options?: {
    mode?: 'mic' | 'loopback';
    deviceId?: string;
  }): Promise<{ rawMicConstraintsApplied: boolean }> {
    const mode = options?.mode ?? 'mic';
    this.stopReceiver();

    const ctx = await this.ensureContext();
    this.rxInputMode = mode;
    this.rxTimeBaseMs = performance.now();

    let rawMicConstraintsApplied = false;

    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.setValueAtTime(190, ctx.currentTime);
    highPass.Q.setValueAtTime(0.707, ctx.currentTime);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.45;
    this.rxFftBuffer = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));

    if (mode === 'mic') {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone access is not supported in this browser.');
      }

      const exactAudioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        ...(options?.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
      };

      try {
        this.rxStream = await navigator.mediaDevices.getUserMedia({
          audio: exactAudioConstraints,
        });
        rawMicConstraintsApplied = true;
      } catch {
        // Fallback if browser rejects explicit constraints
        this.rxStream = await navigator.mediaDevices.getUserMedia({
          audio: options?.deviceId ? { deviceId: options.deviceId } : true,
        });
      }

      this.rxSource = ctx.createMediaStreamSource(this.rxStream);
      this.rxSource.connect(highPass);
      if (this.txLoopbackGain) {
        this.txLoopbackGain.gain.setValueAtTime(0, ctx.currentTime);
      }
    } else {
      // Internal loopback mode: route TX oscillator directly into RX pipeline
      if (this.txLoopbackGain) {
        this.txLoopbackGain.gain.setValueAtTime(0.7, ctx.currentTime);
        this.txLoopbackGain.connect(highPass);
      }
    }

    highPass.connect(analyser);

    this.detector = new NarrowbandToneDetector(ctx.sampleRate, this.dspConfig);
    this.decoder.reset(false);
    this.envelopeHistory.length = 0;

    // Silent sink required so worklet/script processor keeps pulling frames without echo
    const silentSink = ctx.createGain();
    silentSink.gain.setValueAtTime(0, ctx.currentTime);
    silentSink.connect(ctx.destination);
    this.rxSilentSink = silentSink;

    // Attach AudioWorklet (with ScriptProcessor fallback)
    let workletAttached = false;
    if (ctx.audioWorklet) {
      try {
        if (!this.workletLoaded) {
          const blob = new Blob([WORKLET_CODE], {
            type: 'application/javascript',
          });
          const url = URL.createObjectURL(blob);
          try {
            await ctx.audioWorklet.addModule(url);
            this.workletLoaded = true;
          } finally {
            URL.revokeObjectURL(url);
          }
        }

        const workletNode = new AudioWorkletNode(
          ctx,
          'morse-capture-processor',
          { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 },
        );
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          this.handleAudioChunk(event.data);
        };
        highPass.connect(workletNode);
        workletNode.connect(silentSink);
        this.rxWorklet = workletNode;
        workletAttached = true;
      } catch {
        workletAttached = false;
      }
    }

    if (!workletAttached) {
      // Fallback for browsers where Blob AudioWorklet is blocked
      const scriptNode = ctx.createScriptProcessor(512, 1, 1);
      scriptNode.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        this.handleAudioChunk(new Float32Array(input));
      };
      highPass.connect(scriptNode);
      scriptNode.connect(silentSink);
      this.rxScriptNode = scriptNode;
    }

    this.rxHighPass = highPass;
    this.rxAnalyser = analyser;
    this.rxActive = true;

    // Periodic tick for flushing trailing characters, Auto-Tune, and UI updates (~20 Hz)
    this.rxTickTimer = window.setInterval(() => {
      this.rxPeriodicTick();
    }, 50);

    this.emitRxTelemetry();
    return { rawMicConstraintsApplied };
  }

  public stopReceiver(): void {
    this.rxActive = false;

    if (this.rxTickTimer !== null) {
      clearInterval(this.rxTickTimer);
      this.rxTickTimer = null;
    }

    if (this.rxWorklet) {
      this.rxWorklet.port.onmessage = null;
      this.rxWorklet.disconnect();
      this.rxWorklet = null;
    }
    if (this.rxScriptNode) {
      this.rxScriptNode.onaudioprocess = null;
      this.rxScriptNode.disconnect();
      this.rxScriptNode = null;
    }
    if (this.rxAnalyser) {
      this.rxAnalyser.disconnect();
      this.rxAnalyser = null;
    }
    if (this.rxHighPass) {
      if (this.txLoopbackGain) {
        try {
          this.txLoopbackGain.disconnect(this.rxHighPass);
        } catch {
          // ignore if not connected
        }
        if (this.ctx) {
          this.txLoopbackGain.gain.setValueAtTime(0, this.ctx.currentTime);
        }
      }
      this.rxHighPass.disconnect();
      this.rxHighPass = null;
    }
    if (this.rxSource) {
      this.rxSource.disconnect();
      this.rxSource = null;
    }
    if (this.rxSilentSink) {
      this.rxSilentSink.disconnect();
      this.rxSilentSink = null;
    }
    if (this.rxStream) {
      this.rxStream.getTracks().forEach((t) => t.stop());
      this.rxStream = null;
    }

    this.latestToneActive = false;
    this.latestCarrierLocked = false;
    this.latestSnrDb = 0;
    this.emitRxTelemetry();
  }

  private handleAudioChunk(samples: Float32Array): void {
    if (!this.rxActive || !this.detector) return;

    const nowMs = performance.now() - this.rxTimeBaseMs;
    const isSuppressed =
      this.rxInputMode === 'mic' &&
      this.suppressRxDuringTx &&
      (this.txActive || this.manualKeyDown);

    const frames = this.detector.processSamples(samples, nowMs);

    for (const f of frames) {
      const effectiveTone = isSuppressed ? false : f.toneActive;
      this.latestSnrDb = isSuppressed ? 0 : f.snrDb;
      this.latestSignalDbfs = f.signalDbfs;
      this.latestNoiseDbfs = f.noiseDbfs;
      this.latestToneActive = effectiveTone;

      this.envelopeHistory.push({
        snrDb: this.latestSnrDb,
        signalDbfs: f.signalDbfs,
        toneActive: effectiveTone,
        thresholdDb: this.dspConfig.snrThresholdDb,
      });
      if (this.envelopeHistory.length > this.maxEnvelopeHistory) {
        this.envelopeHistory.shift();
      }

      this.decoder.setToneState(effectiveTone, f.timestampMs);
    }
  }

  private rxPeriodicTick(): void {
    if (!this.rxActive) return;

    const nowMs = performance.now() - this.rxTimeBaseMs;
    this.decoder.tick(nowMs);

    if (this.rxAnalyser && this.ctx) {
      this.rxAnalyser.getFloatFrequencyData(this.rxFftBuffer);
      const peak = findCarrierPeakFromFft(
        this.rxFftBuffer,
        this.ctx.sampleRate,
        this.rxAnalyser.fftSize,
        300,
        1800,
        Math.max(9, this.dspConfig.snrThresholdDb),
      );
      this.latestPeakFreq = peak.peakFreq;
      this.latestCarrierLocked = peak.locked;

      const isSuppressed =
        this.rxInputMode === 'mic' &&
        this.suppressRxDuringTx &&
        (this.txActive || this.manualKeyDown);

      if (this.autoTune && peak.locked && !isSuppressed) {
        if (Math.abs(peak.peakFreq - this.autoTuneCandidateFreq) <= 35) {
          this.autoTuneLockStreak++;
        } else {
          this.autoTuneCandidateFreq = peak.peakFreq;
          this.autoTuneLockStreak = 1;
        }

        if (
          this.autoTuneLockStreak >= 2 &&
          Math.abs(peak.peakFreq - this.dspConfig.targetFreq) >= 12
        ) {
          const snapped = Math.round(peak.peakFreq / 5) * 5;
          this.dspConfig.targetFreq = Math.max(300, Math.min(1800, snapped));
          this.detector?.updateConfig({ targetFreq: this.dspConfig.targetFreq });
          this.onAutoTuneFreqChange?.(this.dspConfig.targetFreq);
        }
      } else {
        this.autoTuneLockStreak = 0;
      }
    }

    this.emitRxTelemetry();
  }

  public getSpectrumData(): {
    binsDb: Float32Array;
    sampleRate: number;
    fftSize: number;
  } | null {
    if (!this.rxActive || !this.rxAnalyser || !this.ctx) return null;
    this.rxAnalyser.getFloatFrequencyData(this.rxFftBuffer);
    return {
      binsDb: this.rxFftBuffer,
      sampleRate: this.ctx.sampleRate,
      fftSize: this.rxAnalyser.fftSize,
    };
  }

  public updateDspConfig(partial: Partial<DspConfig>): void {
    this.dspConfig = { ...this.dspConfig, ...partial };
    this.detector?.updateConfig(this.dspConfig);
  }

  public setAutoTune(enabled: boolean): void {
    this.autoTune = enabled;
    this.autoTuneLockStreak = 0;
  }

  public updateDecoderConfig(partial: Partial<DecoderConfig>): void {
    this.decoder.updateConfig(partial);
    this.emitRxTelemetry();
  }

  public clearDecodedText(): void {
    this.decoder.clearText();
    this.emitRxTelemetry();
  }

  public resetDecoderTiming(): void {
    this.decoder.reset(false);
    this.emitRxTelemetry();
  }

  private emitRxTelemetry(): void {
    this.onRxUpdate?.({
      active: this.rxActive,
      inputMode: this.rxInputMode,
      sampleRate: this.ctx?.sampleRate ?? 48000,
      fftSize: this.rxAnalyser?.fftSize ?? 2048,
      targetFreq: this.dspConfig.targetFreq,
      detectedPeakFreq: this.latestPeakFreq,
      snrDb: Math.round(this.latestSnrDb * 10) / 10,
      signalDbfs: Math.round(this.latestSignalDbfs * 10) / 10,
      noiseDbfs: Math.round(this.latestNoiseDbfs * 10) / 10,
      toneActive: this.latestToneActive,
      carrierLocked: this.latestCarrierLocked,
      decoder: this.decoder.getSnapshot(),
    });
  }

  public dispose(): void {
    this.stopTransmit();
    this.stopReceiver();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
