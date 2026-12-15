import React, { useEffect, useRef } from 'react';
import type { MorseAudioEngine, RxTelemetry } from '../lib/audioEngine';

interface SignalVisualizerProps {
  engine: MorseAudioEngine;
  telemetry: RxTelemetry;
  snrThresholdDb: number;
  autoTune: boolean;
  onSelectFreq: (freqHz: number) => void;
}

const MIN_FREQ = 250;
const MAX_FREQ = 1850;

export const SignalVisualizer: React.FC<SignalVisualizerProps> = ({
  engine,
  telemetry,
  snrThresholdDb,
  autoTune,
  onSelectFreq,
}) => {
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const envelopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const threshRef = useRef(snrThresholdDb);
  threshRef.current = snrThresholdDb;

  const freqFromPointer = (
    e: React.PointerEvent<HTMLCanvasElement>,
  ): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const ratio = x / Math.max(1, rect.width);
    const freq = MIN_FREQ + ratio * (MAX_FREQ - MIN_FREQ);
    return Math.round(Math.max(300, Math.min(1800, freq)) / 5) * 5;
  };

  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      drawSpectrum();
      drawEnvelope();
      rafId = requestAnimationFrame(draw);
    };

    const drawSpectrum = () => {
      const canvas = spectrumCanvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = '#07090d';
      ctx.fillRect(0, 0, width, height);

      const padBottom = 18;
      const plotH = height - padBottom;

      // Grid lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 3; i++) {
        const y = (plotH / 4) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Frequency tick labels
      const freqTicks = [400, 700, 1000, 1300, 1600];
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      for (const f of freqTicks) {
        const x = ((f - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * width;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plotH);
        ctx.stroke();

        ctx.fillStyle = '#64748b';
        ctx.fillText(`${f}`, x, height - 4);
      }

      const t = telemetryRef.current;

      // Target passband window highlight (±45 Hz)
      const targetX = ((t.targetFreq - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * width;
      const bandHalfPx = (55 / (MAX_FREQ - MIN_FREQ)) * width;

      ctx.fillStyle = t.toneActive
        ? 'rgba(16, 185, 129, 0.16)'
        : 'rgba(245, 158, 11, 0.10)';
      ctx.fillRect(targetX - bandHalfPx, 0, bandHalfPx * 2, plotH);

      // Center tuning hairline
      ctx.strokeStyle = t.toneActive
        ? 'rgba(52, 211, 153, 0.85)'
        : 'rgba(251, 191, 36, 0.65)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(targetX, 0);
      ctx.lineTo(targetX, plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      // Spectrum curve
      const spec = engine.getSpectrumData();
      if (spec && t.active) {
        const { binsDb, sampleRate, fftSize } = spec;
        const binHz = sampleRate / fftSize;
        const startBin = Math.max(1, Math.floor(MIN_FREQ / binHz));
        const endBin = Math.min(binsDb.length - 1, Math.ceil(MAX_FREQ / binHz));

        const minDb = -105;
        const maxDb = -18;

        ctx.beginPath();
        let firstX = 0;
        let lastX = width;

        for (let b = startBin; b <= endBin; b++) {
          const freq = b * binHz;
          const x = ((freq - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * width;
          const db = Number.isFinite(binsDb[b]) ? binsDb[b] : minDb;
          const norm = Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb)));
          const y = plotH - norm * (plotH - 8) - 2;

          if (b === startBin) {
            firstX = x;
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
          lastX = x;
        }

        // Stroke
        ctx.strokeStyle = t.toneActive ? '#34d399' : '#fbbf24';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Fill underneath
        ctx.lineTo(lastX, plotH);
        ctx.lineTo(firstX, plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, 0, plotH);
        if (t.toneActive) {
          grad.addColorStop(0, 'rgba(52, 211, 153, 0.32)');
          grad.addColorStop(1, 'rgba(52, 211, 153, 0.01)');
        } else {
          grad.addColorStop(0, 'rgba(251, 191, 36, 0.24)');
          grad.addColorStop(1, 'rgba(251, 191, 36, 0.01)');
        }
        ctx.fillStyle = grad;
        ctx.fill();

        // Detected peak indicator dot
        if (t.carrierLocked) {
          const peakX =
            ((t.detectedPeakFreq - MIN_FREQ) / (MAX_FREQ - MIN_FREQ)) * width;
          ctx.fillStyle = '#34d399';
          ctx.beginPath();
          ctx.arc(peakX, 9, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Bottom axis line
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, plotH);
      ctx.lineTo(width, plotH);
      ctx.stroke();

      ctx.restore();
    };

    const drawEnvelope = () => {
      const canvas = envelopeCanvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width === 0 || height === 0) return;

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      ctx.fillStyle = '#07090d';
      ctx.fillRect(0, 0, width, height);

      const stripH = 20;
      const plotH = height - stripH - 4;
      const maxSnr = 38;

      // Subtle grid
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = 1;
      for (const db of [10, 20, 30]) {
        const y = plotH - (db / maxSnr) * (plotH - 8) - 2;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Threshold line
      const threshDb = threshRef.current;
      const threshY = plotH - (Math.min(maxSnr, threshDb) / maxSnr) * (plotH - 8) - 2;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, threshY);
      ctx.lineTo(width, threshY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Envelope history
      const hist = engine.envelopeHistory;
      const maxPts = 320;
      if (hist.length > 1) {
        const stepX = width / (maxPts - 1);
        const startOffset = maxPts - hist.length;

        // Digital keying pulse ribbon at the bottom
        ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(0, plotH + 4, width, stripH);

        for (let i = 0; i < hist.length; i++) {
          const sample = hist[i];
          const x = (startOffset + i) * stepX;
          if (sample.toneActive) {
            ctx.fillStyle = '#10b981';
            ctx.fillRect(x, plotH + 7, Math.max(1.6, stepX + 0.6), stripH - 6);
          }
        }

        // SNR trace
        ctx.beginPath();
        for (let i = 0; i < hist.length; i++) {
          const x = (startOffset + i) * stepX;
          const clampedSnr = Math.max(0, Math.min(maxSnr, hist[i].snrDb));
          const y = plotH - (clampedSnr / maxSnr) * (plotH - 8) - 2;
          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Subtle fill
        const lastX = (startOffset + hist.length - 1) * stepX;
        const firstX = startOffset * stepX;
        ctx.lineTo(lastX, plotH);
        ctx.lineTo(firstX, plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, 0, plotH);
        grad.addColorStop(0, 'rgba(16, 185, 129, 0.25)');
        grad.addColorStop(1, 'rgba(16, 185, 129, 0.01)');
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Divider between envelope and pulse ribbon
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.beginPath();
      ctx.moveTo(0, plotH + 2);
      ctx.lineTo(width, plotH + 2);
      ctx.stroke();

      // Label inside keying strip
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.textAlign = 'left';
      ctx.fillText('KEYING', 6, height - 6);

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [engine]);

  return (
    <section className="panel" aria-label="Live Audio Analyzer">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-tag dsp">DSP</span>
          <h2 className="panel-title">Spectrum &amp; Keying Analyzer</h2>
        </div>
        <div className="action-row">
          <span className="mini-pill">
            PASSBAND {telemetry.targetFreq} Hz {autoTune ? '· AUTO' : '· MANUAL'}
          </span>
          <span className={`mini-pill ${telemetry.carrierLocked ? 'locked' : ''}`}>
            {telemetry.active
              ? telemetry.carrierLocked
                ? `LOCK ${telemetry.detectedPeakFreq} Hz`
                : 'SCANNING'
              : 'STANDBY'}
          </span>
        </div>
      </div>

      <div className="panel-body">
        <div className="visualizer-grid">
          <div className="scope-card">
            <div className="scope-header">
              <strong>AUDIO SPECTRUM (250–1850 Hz)</strong>
              <span>Click/drag to tune</span>
            </div>
            <div className="scope-canvas-wrap interactive">
              <canvas
                ref={spectrumCanvasRef}
                onPointerDown={(e) => {
                  draggingRef.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  onSelectFreq(freqFromPointer(e));
                }}
                onPointerMove={(e) => {
                  if (!draggingRef.current) return;
                  onSelectFreq(freqFromPointer(e));
                }}
                onPointerUp={() => {
                  draggingRef.current = false;
                }}
              />
              {!telemetry.active && (
                <div className="scope-idle-overlay">
                  Start Receiver (Mic or Loopback) to inspect live FFT spectrum
                </div>
              )}
            </div>
          </div>

          <div className="scope-card">
            <div className="scope-header">
              <strong>NARROWBAND SNR &amp; PULSE RIBBON</strong>
              <span>Threshold: {snrThresholdDb} dB</span>
            </div>
            <div className="scope-canvas-wrap">
              <canvas ref={envelopeCanvasRef} />
              {!telemetry.active && (
                <div className="scope-idle-overlay">
                  Real-time detected dots &amp; dashes scroll here
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
