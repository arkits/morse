<img src="assets/icon.svg" width="64" height="64" alt="">

# MORSE // Acoustic CW Transceiver

A browser-based Morse code transmitter and microphone receiver built with React, TypeScript, and the Web Audio API.

## Features

- **Speaker Transmitter (TX)**: Click-free raised-edge CW synthesis, adjustable WPM (5–35), Farnsworth spacing, carrier pitch (350–1200 Hz), beacon loop mode, live character/symbol highlighting, and an interactive **Straight Key** (mouse/touch or `Spacebar`).
- **Microphone Decoder (RX)**: Raw audio capture (`echoCancellation`, `noiseSuppression`, and `autoGainControl` disabled) routed through a Hann-windowed narrowband Goertzel DSP tone detector with sideband noise rejection, carrier peak reverb cutoff, FFT Auto-Tune peak locking, and adaptive bimodal WPM timing recovery.
- **Live Spectrum & Keying Analyzer**: Interactive 250–1850 Hz audio FFT spectrum (click/drag to tune passband) paired with a scrolling narrowband SNR trace and keying pulse ribbon.
- **Internal Loopback Mode**: Self-test decoding silently without a microphone or external speakers.
- **Interactive ITU Reference Chart**: Click any letter, digit, or punctuation symbol to audition its Morse tone.

## Development

```bash
npm install
npm run dev
npm test
npm run build
```
