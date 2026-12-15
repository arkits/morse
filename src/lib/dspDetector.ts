export interface DspConfig {
  targetFreq: number;
  /** Narrowband SNR threshold in dB to turn tone ON (default 10 dB) */
  snrThresholdDb: number;
  /** Hysteresis margin in dB below threshold to turn tone OFF (default 3.5 dB) */
  hysteresisDb: number;
  /** Absolute minimum carrier level in dBFS to ignore pure silence (default -64 dBFS) */
  minSignalDbfs: number;
  /** Relative drop from tracked carrier peak (dB) to reject acoustic reverb tails (default 9 dB) */
  reverbDropDb: number;
  /** Consecutive frames required to confirm a state edge (default 2) */
  debounceFrames: number;
}

export interface DspFrameResult {
  timestampMs: number;
  signalDbfs: number;
  noiseDbfs: number;
  snrDb: number;
  toneActive: boolean;
  stateChanged: boolean;
}

export interface CarrierPeakResult {
  peakFreq: number;
  peakDb: number;
  noiseFloorDb: number;
  snrDb: number;
  locked: boolean;
}

const DEFAULT_DSP_CONFIG: DspConfig = {
  targetFreq: 700,
  snrThresholdDb: 10,
  hysteresisDb: 3.5,
  minSignalDbfs: -64,
  reverbDropDb: 7.5,
  debounceFrames: 2,
};

function medianOf4(a: number, b: number, c: number, d: number): number {
  const arr = [a, b, c, d].sort((x, y) => x - y);
  return (arr[1] + arr[2]) * 0.5;
}

/**
 * Computes normalized Goertzel power at an arbitrary frequency `freqHz`
 * over an already-windowed buffer `samples`.
 *
 * Normalized so that a full-scale sine wave (amp = 1.0) with a Hann window
 * yields power ≈ 1.0 (0 dBFS).
 */
export function goertzelPower(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
  windowGainSum: number,
): number {
  const n = samples.length;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);

  let s0 = 0;
  let s1 = 0;
  let s2 = 0;

  for (let i = 0; i < n; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }

  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  // A unit-amplitude cosine windowed by w[n] has DFT peak = sum(w) / 2
  const norm = windowGainSum * 0.5;
  return Math.max(0, power) / (norm * norm);
}

/**
 * Narrowband CW tone detector using a Hann-windowed sliding Goertzel filter
 * with flanking sideband noise estimation (immunity against speech, claps,
 * and broadband room noise) + Schmitt trigger hysteresis.
 */
export class NarrowbandToneDetector {
  private readonly sampleRate: number;
  private readonly windowSize: number;
  private readonly hopSize: number;
  private readonly hannWindow: Float32Array;
  private readonly hannGainSum: number;

  private readonly ringBuffer: Float32Array;
  private readonly windowedFrame: Float32Array;
  private ringWriteIdx = 0;
  private samplesSinceHop = 0;
  private totalSamplesProcessed = 0;
  private filled = false;

  private config: DspConfig;
  private toneActive = false;
  private pendingState: boolean | null = null;
  private pendingCount = 0;

  private smoothedSnrDb = 0;
  private smoothedSignalDbfs = -90;
  private peakCarrierDbfs = -90;

  constructor(sampleRate: number, config: Partial<DspConfig> = {}) {
    this.sampleRate = sampleRate;
    this.config = { ...DEFAULT_DSP_CONFIG, ...config };

    // Target ~16ms analysis window and ~5.3ms hop regardless of sample rate
    this.windowSize = Math.max(256, Math.round((sampleRate * 0.016) / 64) * 64);
    this.hopSize = Math.max(128, Math.round((sampleRate * 0.00533) / 32) * 32);

    this.hannWindow = new Float32Array(this.windowSize);
    let gainSum = 0;
    for (let i = 0; i < this.windowSize; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (this.windowSize - 1)));
      this.hannWindow[i] = w;
      gainSum += w;
    }
    this.hannGainSum = gainSum;

    this.ringBuffer = new Float32Array(this.windowSize);
    this.windowedFrame = new Float32Array(this.windowSize);
  }

  public updateConfig(partial: Partial<DspConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  public getConfig(): DspConfig {
    return { ...this.config };
  }

  public reset(): void {
    this.ringBuffer.fill(0);
    this.ringWriteIdx = 0;
    this.samplesSinceHop = 0;
    this.filled = false;
    this.toneActive = false;
    this.pendingState = null;
    this.pendingCount = 0;
    this.smoothedSnrDb = 0;
    this.smoothedSignalDbfs = -90;
    this.peakCarrierDbfs = -90;
  }

  /**
   * Process a chunk of mono PCM samples and emit 0..N frame detection results.
   */
  public processSamples(
    chunk: Float32Array,
    baseTimestampMs?: number,
  ): DspFrameResult[] {
    const results: DspFrameResult[] = [];
    const n = this.windowSize;

    for (let i = 0; i < chunk.length; i++) {
      this.ringBuffer[this.ringWriteIdx] = chunk[i];
      this.ringWriteIdx = (this.ringWriteIdx + 1) % n;
      this.totalSamplesProcessed++;
      this.samplesSinceHop++;

      if (!this.filled && this.totalSamplesProcessed >= n) {
        this.filled = true;
      }

      if (this.filled && this.samplesSinceHop >= this.hopSize) {
        this.samplesSinceHop = 0;
        const ts =
          baseTimestampMs !== undefined
            ? baseTimestampMs + ((i + 1 - chunk.length) / this.sampleRate) * 1000
            : (this.totalSamplesProcessed / this.sampleRate) * 1000;
        results.push(this.evaluateWindow(ts));
      }
    }

    return results;
  }

  private evaluateWindow(timestampMs: number): DspFrameResult {
    const n = this.windowSize;
    const start = this.ringWriteIdx;

    // Copy ring buffer in chronological order and apply Hann window
    for (let i = 0; i < n; i++) {
      const idx = (start + i) % n;
      this.windowedFrame[i] = this.ringBuffer[idx] * this.hannWindow[i];
    }

    const f0 = this.config.targetFreq;
    const nyquistSafe = this.sampleRate * 0.45;
    // Place flanking reference probes outside Hann mainlobe (±2 bins ≈ ±125Hz)
    const offsetNear = Math.max(155, (this.sampleRate / n) * 2.6);
    const offsetFar = offsetNear * 1.5;

    const fL2 = Math.max(120, f0 - offsetFar);
    const fL1 = Math.max(160, f0 - offsetNear);
    const fR1 = Math.min(nyquistSafe, f0 + offsetNear);
    const fR2 = Math.min(nyquistSafe, f0 + offsetFar);

    const sigPower = goertzelPower(
      this.windowedFrame,
      this.sampleRate,
      f0,
      this.hannGainSum,
    );
    const pL2 = goertzelPower(
      this.windowedFrame,
      this.sampleRate,
      fL2,
      this.hannGainSum,
    );
    const pL1 = goertzelPower(
      this.windowedFrame,
      this.sampleRate,
      fL1,
      this.hannGainSum,
    );
    const pR1 = goertzelPower(
      this.windowedFrame,
      this.sampleRate,
      fR1,
      this.hannGainSum,
    );
    const pR2 = goertzelPower(
      this.windowedFrame,
      this.sampleRate,
      fR2,
      this.hannGainSum,
    );

    const floorEps = 1e-10;
    const noisePower = Math.max(floorEps, medianOf4(pL2, pL1, pR1, pR2));
    const signalDbfs = 10 * Math.log10(Math.max(floorEps, sigPower));
    const noiseDbfs = 10 * Math.log10(noisePower);
    const snrDb = Math.max(-10, signalDbfs - noiseDbfs);

    // Light smoothing for UI meter stability while keeping raw snrDb crisp for keying
    this.smoothedSnrDb = this.smoothedSnrDb * 0.45 + snrDb * 0.55;
    this.smoothedSignalDbfs = this.smoothedSignalDbfs * 0.45 + signalDbfs * 0.55;

    const onThresh = this.config.snrThresholdDb;
    const offThresh = Math.max(2, onThresh - this.config.hysteresisDb);

    // Track active carrier peak to cut off decaying acoustic room reverb tails cleanly
    const hopSec = this.hopSize / this.sampleRate;
    if (snrDb >= onThresh && signalDbfs >= this.config.minSignalDbfs) {
      if (signalDbfs > this.peakCarrierDbfs) {
        this.peakCarrierDbfs = this.peakCarrierDbfs * 0.2 + signalDbfs * 0.8;
      } else {
        this.peakCarrierDbfs = Math.max(
          signalDbfs,
          this.peakCarrierDbfs - 2.5 * hopSec,
        );
      }
    } else {
      // Decay peak gently during silence (~7 dB/s) so weaker stations can still lock
      this.peakCarrierDbfs = Math.max(-90, this.peakCarrierDbfs - 7.0 * hopSec);
    }

    const relativeOnFloor = this.peakCarrierDbfs - this.config.reverbDropDb;
    const relativeOffFloor =
      this.peakCarrierDbfs - (this.config.reverbDropDb + 2.0);
    const effectiveOnFloor = Math.max(
      this.config.minSignalDbfs,
      relativeOnFloor,
    );
    const effectiveOffFloor = Math.max(
      this.config.minSignalDbfs - 4,
      relativeOffFloor,
    );

    const rawActive = this.toneActive
      ? snrDb >= offThresh && signalDbfs >= effectiveOffFloor
      : snrDb >= onThresh && signalDbfs >= effectiveOnFloor;

    let stateChanged = false;
    const needed = Math.max(1, this.config.debounceFrames);

    if (rawActive !== this.toneActive) {
      if (this.pendingState === rawActive) {
        this.pendingCount++;
      } else {
        this.pendingState = rawActive;
        this.pendingCount = 1;
      }

      if (this.pendingCount >= needed) {
        this.toneActive = rawActive;
        this.pendingState = null;
        this.pendingCount = 0;
        stateChanged = true;
      }
    } else {
      this.pendingState = null;
      this.pendingCount = 0;
    }

    return {
      timestampMs,
      signalDbfs,
      noiseDbfs,
      snrDb,
      toneActive: this.toneActive,
      stateChanged,
    };
  }
}

/**
 * Analyzes FFT frequency-domain dB bins (from Web Audio AnalyserNode.getFloatFrequencyData)
 * within [minFreq, maxFreq] and finds the strongest narrowband carrier peak
 * using parabolic interpolation across adjacent bins.
 */
export function findCarrierPeakFromFft(
  fftDb: Float32Array,
  sampleRate: number,
  fftSize: number,
  minFreq = 300,
  maxFreq = 1800,
  lockSnrDb = 11,
): CarrierPeakResult {
  const binHz = sampleRate / fftSize;
  const startBin = Math.max(2, Math.floor(minFreq / binHz));
  const endBin = Math.min(fftDb.length - 3, Math.ceil(maxFreq / binHz));

  if (endBin <= startBin) {
    return {
      peakFreq: 700,
      peakDb: -100,
      noiseFloorDb: -100,
      snrDb: 0,
      locked: false,
    };
  }

  const values: number[] = [];
  let maxBin = startBin;
  let maxDb = -Infinity;

  for (let i = startBin; i <= endBin; i++) {
    const v = Number.isFinite(fftDb[i]) ? fftDb[i] : -120;
    values.push(v);
    if (v > maxDb) {
      maxDb = v;
      maxBin = i;
    }
  }

  values.sort((a, b) => a - b);
  const noiseFloorDb = values[Math.floor(values.length * 0.5)] ?? -100;
  const snrDb = Math.max(0, maxDb - noiseFloorDb);

  // Parabolic interpolation around maxBin for sub-bin frequency accuracy
  const left = Number.isFinite(fftDb[maxBin - 1]) ? fftDb[maxBin - 1] : maxDb - 6;
  const center = maxDb;
  const right = Number.isFinite(fftDb[maxBin + 1]) ? fftDb[maxBin + 1] : maxDb - 6;
  const denom = left - 2 * center + right;
  const delta = Math.abs(denom) > 1e-6 ? 0.5 * ((left - right) / denom) : 0;
  const clampedDelta = Math.max(-0.5, Math.min(0.5, delta));
  const peakFreq = (maxBin + clampedDelta) * binHz;

  return {
    peakFreq: Math.round(peakFreq),
    peakDb: maxDb,
    noiseFloorDb,
    snrDb,
    locked: snrDb >= lockSnrDb && maxDb > -82,
  };
}
