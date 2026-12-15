import { decodeMorseSequence, unitMsToWpm, wpmToUnitMs } from './morseTable';

export interface DecoderConfig {
  autoWpm: boolean;
  manualWpm: number;
  minMarkMs: number;
  /** Maximum valid WPM for auto tracking */
  maxWpm: number;
  /** Minimum valid WPM for auto tracking */
  minWpm: number;
  /** Optional multiplier (>1) for stretched Farnsworth inter-char/word spacing */
  farnsworthSpacing: boolean;
}

export interface DecoderSnapshot {
  decodedText: string;
  currentSymbols: string;
  candidateChar: string;
  estimatedWpm: number;
  dotMs: number;
  dashMs: number;
  reverbBiasMs: number;
  toneActive: boolean;
}

export interface DecodedSymbolEvent {
  type: 'dot' | 'dash' | 'char' | 'space';
  value: string;
  timestampMs: number;
  durationMs?: number;
}

const DEFAULT_CONFIG: DecoderConfig = {
  autoWpm: true,
  manualWpm: 16,
  minMarkMs: 18,
  minWpm: 5,
  maxWpm: 45,
  farnsworthSpacing: false,
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Streaming adaptive Morse code timing decoder.
 *
 * Consumes tone ON/OFF transitions and periodic ticks (in milliseconds).
 * Uses bimodal clustering on recent mark durations to track sender WPM
 * automatically and estimates acoustic reverb elongation so both marks
 * and inter-symbol spaces remain accurately classified over speaker-to-mic links.
 */
export class AdaptiveMorseDecoder {
  private config: DecoderConfig;

  private toneActive = false;
  private lastTransitionMs: number | null = null;

  private dotMs: number;
  private dashMs: number;
  private unitMs: number;
  private reverbBiasMs = 0;

  private recentMarks: number[] = [];
  private readonly maxRecentMarks = 28;
  private lastSpaceMs: number | null = null;
  private bimodalLocked = false;

  private currentSymbols = '';
  private decodedText = '';
  private wordSpaceEmitted = true;
  private charCommittedSinceLastMark = true;

  private onEvent?: (event: DecodedSymbolEvent) => void;

  constructor(
    config: Partial<DecoderConfig> = {},
    onEvent?: (event: DecodedSymbolEvent) => void,
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.unitMs = wpmToUnitMs(this.config.manualWpm);
    this.dotMs = this.unitMs;
    this.dashMs = this.unitMs * 3;
    this.onEvent = onEvent;
  }

  public updateConfig(partial: Partial<DecoderConfig>): void {
    const prevAuto = this.config.autoWpm;
    this.config = { ...this.config, ...partial };
    if (!this.config.autoWpm) {
      this.unitMs = wpmToUnitMs(this.config.manualWpm);
      this.dotMs = this.unitMs;
      this.dashMs = this.unitMs * 3;
      this.reverbBiasMs = 0;
    } else if (!prevAuto && this.config.autoWpm) {
      this.recentMarks = [];
      this.lastSpaceMs = null;
      this.bimodalLocked = false;
      this.unitMs = wpmToUnitMs(this.config.manualWpm);
      this.dotMs = this.unitMs;
      this.dashMs = this.unitMs * 3;
      this.reverbBiasMs = 0;
    }
  }

  public reset(clearText = true): void {
    this.toneActive = false;
    this.lastTransitionMs = null;
    this.currentSymbols = '';
    this.wordSpaceEmitted = true;
    this.charCommittedSinceLastMark = true;
    this.recentMarks = [];
    this.lastSpaceMs = null;
    this.bimodalLocked = false;
    this.unitMs = wpmToUnitMs(this.config.manualWpm);
    this.dotMs = this.unitMs;
    this.dashMs = this.unitMs * 3;
    this.reverbBiasMs = 0;
    if (clearText) {
      this.decodedText = '';
    }
  }

  public clearText(): void {
    this.decodedText = '';
    this.currentSymbols = '';
    this.wordSpaceEmitted = true;
    this.charCommittedSinceLastMark = true;
  }

  /**
   * Feed a tone ON/OFF state change with a monotonic timestamp in ms.
   */
  public setToneState(isOn: boolean, timestampMs: number): void {
    if (isOn === this.toneActive) {
      this.tick(timestampMs);
      return;
    }

    if (this.lastTransitionMs === null) {
      this.toneActive = isOn;
      this.lastTransitionMs = timestampMs;
      return;
    }

    const durationMs = Math.max(0, timestampMs - this.lastTransitionMs);
    this.lastTransitionMs = timestampMs;
    this.toneActive = isOn;

    if (!isOn) {
      // Tone just ended -> classify mark duration
      this.handleMark(durationMs, timestampMs);
    } else {
      // Silence just ended -> classify gap duration
      this.handleSpace(durationMs, timestampMs);
    }
  }

  /**
   * Call periodically (e.g. every animation frame or audio frame) so pending
   * characters and word spaces commit promptly after a transmission stops.
   */
  public tick(timestampMs: number): void {
    if (this.toneActive || this.lastTransitionMs === null) {
      return;
    }

    const silenceMs = timestampMs - this.lastTransitionMs;
    const charGapThreshold = this.getCharGapThresholdMs();
    const wordGapThreshold = this.getWordGapThresholdMs();

    if (!this.charCommittedSinceLastMark && silenceMs >= charGapThreshold) {
      this.commitCurrentChar(timestampMs);
    }

    if (
      this.charCommittedSinceLastMark &&
      !this.wordSpaceEmitted &&
      this.decodedText.length > 0 &&
      silenceMs >= wordGapThreshold
    ) {
      this.emitWordSpace(timestampMs);
    }
  }

  private handleMark(durationMs: number, timestampMs: number): void {
    const minValid = Math.min(this.config.minMarkMs, this.unitMs * 0.35);
    const maxValid = wpmToUnitMs(this.config.minWpm) * 5.5;

    if (durationMs < minValid || durationMs > maxValid) {
      return;
    }

    if (this.config.autoWpm) {
      this.recordAndAdaptTiming(durationMs);
    }

    // Geometric mean between observed dot and dash durations is robust
    // against both speed drift and constant acoustic reverb elongation.
    const boundaryMs = Math.sqrt(this.dotMs * this.dashMs);
    const symbol: '.' | '-' = durationMs < boundaryMs ? '.' : '-';

    // Prevent runaway garbage symbol strings from noise bursts
    if (this.currentSymbols.length >= 10) {
      this.commitCurrentChar(timestampMs);
    }

    this.currentSymbols += symbol;
    this.charCommittedSinceLastMark = false;
    this.wordSpaceEmitted = false;

    this.onEvent?.({
      type: symbol === '.' ? 'dot' : 'dash',
      value: symbol,
      timestampMs,
      durationMs,
    });
  }

  private handleSpace(durationMs: number, timestampMs: number): void {
    this.lastSpaceMs = durationMs;
    const charGapThreshold = this.getCharGapThresholdMs();
    const wordGapThreshold = this.getWordGapThresholdMs();

    if (!this.charCommittedSinceLastMark && durationMs >= charGapThreshold) {
      this.commitCurrentChar(timestampMs);
    }

    if (
      !this.wordSpaceEmitted &&
      this.decodedText.length > 0 &&
      durationMs >= wordGapThreshold
    ) {
      this.emitWordSpace(timestampMs);
    }
  }

  private recordAndAdaptTiming(markMs: number): void {
    const minUnitMs = wpmToUnitMs(this.config.maxWpm);
    const maxUnitMs = wpmToUnitMs(this.config.minWpm);

    this.recentMarks.push(markMs);
    if (this.recentMarks.length > this.maxRecentMarks) {
      this.recentMarks.shift();
    }

    // Fast initial lock #1: single very long opening mark (e.g. slow sender starting with a dash)
    if (this.recentMarks.length === 1 && !this.bimodalLocked) {
      if (markMs > this.unitMs * 3.2) {
        const estUnit = Math.max(minUnitMs, Math.min(maxUnitMs, markMs / 3));
        this.unitMs = estUnit;
        this.dotMs = estUnit;
        this.dashMs = markMs;
      }
      return;
    }

    if (this.recentMarks.length < 2) {
      return;
    }

    const sorted = [...this.recentMarks].sort((a, b) => a - b);
    // Use 10th / 90th percentile-ish bounds when enough samples exist to resist single outliers
    const lowIdx = sorted.length >= 8 ? 1 : 0;
    const highIdx = sorted.length >= 8 ? sorted.length - 2 : sorted.length - 1;
    const minVal = sorted[lowIdx];
    const maxVal = sorted[highIdx];

    if (minVal <= 0 || maxVal / minVal < 1.85) {
      // Fast initial lock #2: before seeing both dots and dashes, if consecutive marks
      // match the intra-character gap (1:1:1 rhythm), they are dots!
      if (!this.bimodalLocked && this.lastSpaceMs !== null) {
        const prevMark = this.recentMarks[this.recentMarks.length - 2];
        const avgMark = (prevMark + markMs) * 0.5;
        const spaceRatio = this.lastSpaceMs / avgMark;
        if (spaceRatio >= 0.55 && spaceRatio <= 1.55) {
          const estUnit = Math.max(
            minUnitMs,
            Math.min(maxUnitMs, median([prevMark, markMs, this.lastSpaceMs])),
          );
          this.unitMs = estUnit;
          this.dotMs = avgMark;
          this.dashMs = avgMark + 2 * estUnit;
        }
      }
      return;
    }

    // Two-iteration 1D bimodal clustering (dot cluster vs dash cluster)
    let split = Math.sqrt(minVal * maxVal);
    let shortMed = minVal;
    let longMed = maxVal;

    for (let iter = 0; iter < 3; iter++) {
      const shorts = sorted.filter((v) => v < split);
      const longs = sorted.filter((v) => v >= split);
      if (shorts.length === 0 || longs.length === 0) break;
      shortMed = median(shorts);
      longMed = median(longs);
      split = Math.sqrt(shortMed * longMed);
    }

    const ratio = longMed / shortMed;
    if (ratio < 1.85 || ratio > 4.6) {
      return;
    }

    // If room reverb adds +delta to every mark:
    //   observedDot  = U + delta
    //   observedDash = 3U + delta
    // Then U = (observedDash - observedDot) / 2 cancels delta!
    const rawUnit = (longMed - shortMed) / 2;

    if (rawUnit < minUnitMs || rawUnit > maxUnitMs) {
      return;
    }

    this.bimodalLocked = true;

    // Smoothly track changes (fast snap on first few marks, steady EMA afterwards)
    const alpha = this.recentMarks.length <= 6 ? 0.8 : 0.35;
    this.dotMs = this.dotMs * (1 - alpha) + shortMed * alpha;
    this.dashMs = this.dashMs * (1 - alpha) + longMed * alpha;
    this.unitMs = Math.max(
      minUnitMs,
      Math.min(maxUnitMs, this.unitMs * (1 - alpha) + rawUnit * alpha),
    );

    const estBias = this.dotMs - this.unitMs;
    this.reverbBiasMs = Math.max(0, Math.min(this.unitMs * 0.38, estBias));
  }

  private getCharGapThresholdMs(): number {
    // Standard: intra = 1U, inter = 3U -> midpoint = 2.0U (shifted by -reverbBias)
    return Math.max(this.unitMs * 1.45, this.unitMs * 2.1 - this.reverbBiasMs);
  }

  private getWordGapThresholdMs(): number {
    // Standard: inter = 3U, word = 7U -> midpoint = 5.2U (shifted by -reverbBias).
    // In Farnsworth mode, inter-character gaps are stretched so require a wider word gap.
    const mult = this.config.farnsworthSpacing ? 10.5 : 5.2;
    return Math.max(this.unitMs * 3.8, this.unitMs * mult - this.reverbBiasMs);
  }

  private commitCurrentChar(timestampMs: number): void {
    this.charCommittedSinceLastMark = true;
    if (!this.currentSymbols) return;

    const decoded = decodeMorseSequence(this.currentSymbols);
    const out = decoded || '';
    this.decodedText += out;
    this.currentSymbols = '';

    this.onEvent?.({
      type: 'char',
      value: out,
      timestampMs,
    });
  }

  private emitWordSpace(timestampMs: number): void {
    this.wordSpaceEmitted = true;
    if (!this.decodedText.endsWith(' ')) {
      this.decodedText += ' ';
      this.onEvent?.({
        type: 'space',
        value: ' ',
        timestampMs,
      });
    }
  }

  public getSnapshot(): DecoderSnapshot {
    return {
      decodedText: this.decodedText,
      currentSymbols: this.currentSymbols,
      candidateChar: decodeMorseSequence(this.currentSymbols),
      estimatedWpm: Math.round(unitMsToWpm(this.unitMs) * 10) / 10,
      dotMs: Math.round(this.unitMs * 10) / 10,
      dashMs: Math.round(this.dashMs * 10) / 10,
      reverbBiasMs: Math.round(this.reverbBiasMs * 10) / 10,
      toneActive: this.toneActive,
    };
  }
}
