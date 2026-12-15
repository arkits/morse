import { describe, expect, it } from 'vitest';
import { AdaptiveMorseDecoder } from '../adaptiveDecoder';
import {
  findCarrierPeakFromFft,
  NarrowbandToneDetector,
} from '../dspDetector';
import { buildMorseTimeline, textToMorseString } from '../morseTable';

/**
 * Generates realistic synthetic PCM audio for a Morse transmission,
 * optionally adding additive white noise and simulated exponential room reverb.
 */
function synthesizeMorseAudio(options: {
  text: string;
  wpm: number;
  farnsworthWpm?: number;
  freqHz: number;
  sampleRate?: number;
  amplitude?: number;
  noiseAmplitude?: number;
  reverbDecayMs?: number;
  leadSilenceMs?: number;
  tailSilenceMs?: number;
}): { samples: Float32Array; sampleRate: number } {
  const sampleRate = options.sampleRate ?? 48000;
  const amp = options.amplitude ?? 0.35;
  const noiseAmp = options.noiseAmplitude ?? 0;
  const leadMs = options.leadSilenceMs ?? 120;
  const tailMs = options.tailSilenceMs ?? 800;

  const timeline = buildMorseTimeline(
    options.text,
    options.wpm,
    options.farnsworthWpm,
  );
  const totalMs = leadMs + timeline.totalDurationMs + tailMs;
  const totalSamples = Math.ceil((totalMs / 1000) * sampleRate);
  const samples = new Float32Array(totalSamples);

  // Build raised-edge envelope
  const envelope = new Float32Array(totalSamples);
  const rampSamples = Math.round(0.005 * sampleRate);

  for (const p of timeline.pulses) {
    const s0 = Math.round(((leadMs + p.startMs) / 1000) * sampleRate);
    const s1 = Math.round(((leadMs + p.endMs) / 1000) * sampleRate);
    const r = Math.min(rampSamples, Math.floor((s1 - s0) * 0.25));
    for (let i = s0; i < s1 && i < totalSamples; i++) {
      let g = 1;
      if (i - s0 < r) {
        g = (i - s0) / r;
      } else if (s1 - i < r) {
        g = (s1 - i) / r;
      }
      envelope[i] = Math.max(envelope[i], g);
    }
  }

  // Optional room reverb smearing on envelope (models acoustic decay tail)
  if (options.reverbDecayMs && options.reverbDecayMs > 0) {
    const decayCoeff = Math.exp(-1000 / (options.reverbDecayMs * sampleRate));
    let tail = 0;
    for (let i = 0; i < totalSamples; i++) {
      tail = Math.max(envelope[i], tail * decayCoeff);
      envelope[i] = tail;
    }
  }

  // Deterministic pseudo-random noise (LCG)
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < totalSamples; i++) {
    const carrier = Math.sin((2 * Math.PI * options.freqHz * i) / sampleRate);
    const noise = noiseAmp > 0 ? nextRand() * noiseAmp : 0;
    samples[i] = envelope[i] * amp * carrier + noise;
  }

  return { samples, sampleRate };
}

function runFullDecodePipeline(
  samples: Float32Array,
  sampleRate: number,
  targetFreq: number,
  decoderInitialWpm = 16,
  autoWpm = true,
  farnsworthSpacing = false,
): { text: string; estimatedWpm: number } {
  const detector = new NarrowbandToneDetector(sampleRate, {
    targetFreq,
    snrThresholdDb: 10,
    hysteresisDb: 3.5,
  });
  const decoder = new AdaptiveMorseDecoder({
    autoWpm,
    manualWpm: decoderInitialWpm,
    farnsworthSpacing,
  });

  const chunkSize = 256;
  let lastTs = 0;
  for (let offset = 0; offset < samples.length; offset += chunkSize) {
    const chunk = samples.subarray(
      offset,
      Math.min(offset + chunkSize, samples.length),
    );
    const frames = detector.processSamples(chunk);
    for (const f of frames) {
      decoder.setToneState(f.toneActive, f.timestampMs);
      lastTs = f.timestampMs;
    }
  }
  decoder.tick(lastTs + 900);

  const snap = decoder.getSnapshot();
  return {
    text: snap.decodedText.trim(),
    estimatedWpm: snap.estimatedWpm,
  };
}

describe('Morse table & encoder', () => {
  it('encodes text to standard ITU Morse', () => {
    expect(textToMorseString('SOS')).toBe('... --- ...');
    expect(textToMorseString('HELLO WORLD')).toBe(
      '.... . .-.. .-.. ---  /  .-- --- .-. .-.. -..',
    );
  });
});

describe('End-to-end DSP + Adaptive Morse Decoder', () => {
  it('decodes clean 18 WPM audio at 700 Hz accurately', () => {
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'CQ CQ DE MORSE K',
      wpm: 18,
      freqHz: 700,
    });

    const result = runFullDecodePipeline(samples, sampleRate, 700, 16, true);
    expect(result.text).toBe('CQ CQ DE MORSE K');
    expect(result.estimatedWpm).toBeGreaterThan(15.5);
    expect(result.estimatedWpm).toBeLessThan(20.5);
  });

  it('auto-adapts when sender speed differs sharply (26 WPM sent, decoder starts at 12 WPM)', () => {
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'HELLO WORLD 73',
      wpm: 26,
      freqHz: 650,
    });

    const result = runFullDecodePipeline(samples, sampleRate, 650, 12, true);
    expect(result.text).toBe('HELLO WORLD 73');
    expect(result.estimatedWpm).toBeGreaterThan(23);
    expect(result.estimatedWpm).toBeLessThan(29);
  });

  it('decodes slow 9 WPM audio accurately when starting at 18 WPM', () => {
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'TEST 123',
      wpm: 9,
      freqHz: 800,
    });

    const result = runFullDecodePipeline(samples, sampleRate, 800, 18, true);
    expect(result.text).toBe('TEST 123');
    expect(result.estimatedWpm).toBeGreaterThan(7.5);
    expect(result.estimatedWpm).toBeLessThan(11);
  });

  it('decodes noisy audio with strong broadband noise (low acoustic SNR)', () => {
    // Signal amplitude 0.20, broadband noise amplitude 0.25 -> raw broadband SNR < 0 dB!
    // Narrowband Goertzel filter should still cleanly pull the CW tone out of the noise.
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'PARIS RADIO',
      wpm: 16,
      freqHz: 720,
      amplitude: 0.2,
      noiseAmplitude: 0.25,
    });

    const result = runFullDecodePipeline(samples, sampleRate, 720, 16, true);
    expect(result.text).toBe('PARIS RADIO');
  });

  it('decodes speaker-to-mic audio with simulated room reverb tail', () => {
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'ACOUSTIC LINK OK',
      wpm: 18,
      freqHz: 700,
      amplitude: 0.35,
      noiseAmplitude: 0.04,
      reverbDecayMs: 14,
    });

    const result = runFullDecodePipeline(samples, sampleRate, 700, 16, true);
    expect(result.text).toBe('ACOUSTIC LINK OK');
  });

  it('decodes Farnsworth-spaced transmissions accurately', () => {
    const { samples, sampleRate } = synthesizeMorseAudio({
      text: 'QRZ DE TEST',
      wpm: 20,
      farnsworthWpm: 12,
      freqHz: 700,
    });

    const result = runFullDecodePipeline(
      samples,
      sampleRate,
      700,
      18,
      true,
      true,
    );
    expect(result.text).toBe('QRZ DE TEST');
  });

  it('rejects broadband noise bursts without false triggers', () => {
    const sampleRate = 48000;
    const samples = new Float32Array(sampleRate * 2);
    let seed = 42;
    for (let i = 0; i < samples.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      samples[i] = ((seed / 0xffffffff) * 2 - 1) * 0.4;
    }

    const result = runFullDecodePipeline(samples, sampleRate, 700, 16, true);
    expect(result.text).toBe('');
  });

  it('finds carrier peak accurately from FFT spectrum bins', () => {
    const sampleRate = 48000;
    const fftSize = 2048;
    const binHz = sampleRate / fftSize;
    const bins = new Float32Array(fftSize / 2).fill(-75);

    // Inject a strong carrier peak around 845 Hz
    const targetBin = Math.round(845 / binHz);
    bins[targetBin - 1] = -38;
    bins[targetBin] = -20;
    bins[targetBin + 1] = -36;

    const peak = findCarrierPeakFromFft(bins, sampleRate, fftSize);
    expect(peak.locked).toBe(true);
    expect(peak.snrDb).toBeGreaterThan(40);
    expect(Math.abs(peak.peakFreq - targetBin * binHz)).toBeLessThan(15);
  });
});
