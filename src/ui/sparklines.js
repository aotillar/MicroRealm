/**
 * Canvas 2D Sparkline Renderer for Tiny Civilizations Telemetry.
 * Guards DOM globals so module imports cleanly in headless Node.js.
 */

/**
 * Render a single telemetry sparkline with shaded target band.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {number[]} values
 * @param {object} [options]
 */
export function renderSparkline(ctx, width, height, values, options = {}) {
  if (!ctx || width <= 0 || height <= 0) return;

  const min = options.min ?? 0;
  const max = options.max ?? 100;
  const bandMin = options.bandMin ?? null;
  const bandMax = options.bandMax ?? null;
  const strokeColor = options.strokeColor ?? '#8c2d23';
  const bandColor = options.bandColor ?? 'rgba(65, 118, 86, 0.16)';
  const label = options.label ?? '';
  const unit = options.unit ?? '';

  const padL = 6;
  const padR = 6;
  const padT = 18;
  const padB = 6;
  const plotW = Math.max(10, width - padL - padR);
  const plotH = Math.max(10, height - padT - padB);
  const span = Math.max(1e-6, max - min);

  const yFor = (v) => {
    const clamped = Math.max(min, Math.min(max, v));
    return padT + plotH - ((clamped - min) / span) * plotH;
  };

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  // Archival card background
  ctx.fillStyle = '#efe5ce';
  ctx.fillRect(0, 0, width, height);

  // Target band shading
  if (bandMin !== null && bandMax !== null) {
    const yTop = yFor(bandMax);
    const yBot = yFor(bandMin);
    ctx.fillStyle = bandColor;
    ctx.fillRect(padL, yTop, plotW, Math.max(1, yBot - yTop));

    ctx.strokeStyle = 'rgba(65, 118, 86, 0.35)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yTop);
    ctx.lineTo(padL + plotW, yTop);
    ctx.moveTo(padL, yBot);
    ctx.lineTo(padL + plotW, yBot);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Header label & latest value
  const latest = values && values.length > 0 ? values[values.length - 1] : 0;
  const formattedVal =
    typeof options.formatValue === 'function'
      ? options.formatValue(latest)
      : `${latest}${unit}`;

  ctx.font = 'bold 10px Georgia, serif';
  ctx.fillStyle = '#3b2e22';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(label, 6, 4);

  ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = strokeColor;
  ctx.textAlign = 'right';
  ctx.fillText(formattedVal, width - 6, 3);

  // Sparkline trace
  if (values && values.length > 0) {
    ctx.beginPath();
    const n = values.length;
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? padL + plotW : padL + (i / (n - 1)) * plotW;
      const y = yFor(values[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Subtle area fill beneath curve
    const lastX = padL + plotW;
    const firstX = n === 1 ? padL + plotW : padL;
    ctx.lineTo(lastX, padT + plotH);
    ctx.lineTo(firstX, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = options.areaColor ?? 'rgba(140, 45, 35, 0.10)';
    ctx.fill();

    // Latest point dot
    const dotY = yFor(latest);
    ctx.fillStyle = strokeColor;
    ctx.beginPath();
    ctx.arc(lastX, dotY, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Border frame
  ctx.strokeStyle = '#c5b493';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  ctx.restore();
}

/**
 * Render all three dashboard telemetry sparklines onto their canvas elements.
 */
export function renderDashboardSparklines(canvases, telemetryHistory) {
  if (!canvases || !telemetryHistory) return;

  const configs = [
    {
      canvas: canvases.activeFactions,
      values: telemetryHistory.activeFactions,
      label: 'Active Factions',
      min: 0,
      max: 16,
      bandMin: 3,
      bandMax: 12,
      strokeColor: '#2a5c45',
      areaColor: 'rgba(42, 92, 69, 0.12)',
      formatValue: (v) => String(v | 0),
    },
    {
      canvas: canvases.hegemonSharePct,
      values: telemetryHistory.hegemonSharePct,
      label: 'Hegemon Share %',
      min: 0,
      max: 100,
      bandMin: 0,
      bandMax: 75,
      strokeColor: '#8c2d23',
      areaColor: 'rgba(140, 45, 35, 0.12)',
      formatValue: (v) => `${Number(v).toFixed(1)}%`,
    },
    {
      canvas: canvases.eventsPerTick,
      values: telemetryHistory.eventsPerTick,
      label: 'Events / Tick',
      min: 0,
      max: 0.75,
      bandMin: 0.05,
      bandMax: 0.5,
      strokeColor: '#25557a',
      areaColor: 'rgba(37, 85, 122, 0.12)',
      formatValue: (v) => Number(v).toFixed(2),
    },
  ];

  for (let i = 0; i < configs.length; i++) {
    const cfg = configs[i];
    if (!cfg.canvas) continue;
    const ctx = cfg.canvas.getContext('2d');
    if (!ctx) continue;
    renderSparkline(ctx, cfg.canvas.width, cfg.canvas.height, cfg.values, cfg);
  }
}
