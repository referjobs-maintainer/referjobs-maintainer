import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://getreferjobs.com/api/sources';
const HISTORY_PATH = path.resolve('data/daily-history.json');
const SVG_PATH = path.resolve('assets/jobs-heatmap.svg');

const BLUE_SCALE = ['#ebedf0', '#dbeafe', '#93c5fd', '#3b82f6', '#0060f5'];
const DISPLAY_FONT = "'Bricolage Grotesque', 'Sora', 'DM Sans', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const BODY_FONT = "'DM Sans', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function isoDate(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

function esc(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatCompact(n) {
  if (n >= 1000) {
    const k = n / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(n);
}

function colorForValue(val, maxVal) {
  if (!val || val <= 0) return BLUE_SCALE[0];
  if (maxVal <= 0) return BLUE_SCALE[2];
  const ratio = val / maxVal;
  if (ratio <= 0.25) return BLUE_SCALE[1];
  if (ratio <= 0.50) return BLUE_SCALE[2];
  if (ratio <= 0.75) return BLUE_SCALE[3];
  return BLUE_SCALE[4];
}

async function main() {
  const res = await fetch(API_URL, {
    headers: { 'User-Agent': 'referjobs-maintainer-heatmap/1.0' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${API_URL}`);
  const payload = await res.json();
  const sources = Array.isArray(payload.sources) ? payload.sources : [];

  const totalJobs = sources.reduce((sum, s) => sum + (Number(s.jobs) || 0), 0);
  const activeSources = sources.filter((s) => (Number(s.jobs) || 0) > 0).length;
  const today = isoDate();

  const history = readJson(HISTORY_PATH, { days: {} });
  if (!history.days || typeof history.days !== 'object') history.days = {};

  const dates = Object.keys(history.days).sort();
  const prevDate = dates.filter((d) => d < today).pop();
  const prevTotal = prevDate ? Number(history.days[prevDate]?.totalJobs || 0) : totalJobs;
  const delta = prevDate ? totalJobs - prevTotal : 0;

  history.days[today] = {
    totalJobs,
    activeSources,
    delta,
    updatedAt: new Date().toISOString()
  };

  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(history, null, 2) + '\n', 'utf8');

  // Build 52-week (364-day) calendar ending today, aligned to Sunday columns
  const end = new Date(`${today}T00:00:00Z`);
  const endDay = end.getUTCDay();
  const totalCols = 52;
  const start = new Date(end);
  start.setUTCDate(end.getUTCDate() - ((totalCols - 1) * 7 + endDay));

  const values = [];
  for (let col = 0; col < totalCols; col++) {
    for (let row = 0; row < 7; row++) {
      const cellDate = new Date(start);
      cellDate.setUTCDate(start.getUTCDate() + col * 7 + row);
      const key = isoDate(cellDate);
      const entry = history.days[key];
      const metric = entry ? Math.max(entry.totalJobs, 1) : 0;
      values.push({ col, row, key, entry, metric, future: cellDate > end });
    }
  }

  const maxMetric = Math.max(...values.map((v) => v.metric), 0);

  const cellSize = 11;
  const gap = 3;
  const step = cellSize + gap;
  const leftPad = 42;
  const topPad = 56;
  const width = leftPad + totalCols * step + 22;
  const height = topPad + 7 * step + 48;

  const rects = values
    .filter((v) => !v.future)
    .map((v) => {
      const x = leftPad + v.col * step;
      const y = topPad + v.row * step;
      const fill = colorForValue(v.metric, maxMetric);
      const tip = v.entry
        ? `${v.key}: ${v.entry.totalJobs.toLocaleString('en-US')} live jobs`
        : `${v.key}: no data`;
      return `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" fill="${fill}"><title>${esc(tip)}</title></rect>`;
    })
    .join('\n  ');

  const monthLabels = [];
  let lastMonth = -1;
  let lastLabelCol = -99;
  for (let col = 0; col < totalCols; col++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + col * 7);
    const m = d.getUTCMonth();
    if (m !== lastMonth) {
      lastMonth = m;
      // Skip col 0 if a new month starts in col 1 or 2 so adjacent labels never overlap
      if (col === 0) {
        const dNext = new Date(start);
        dNext.setUTCDate(start.getUTCDate() + 14);
        if (dNext.getUTCMonth() !== m) continue;
      }
      if (col - lastLabelCol < 3) continue;
      lastLabelCol = col;
      const label = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
      monthLabels.push(
        `<text x="${leftPad + col * step}" y="${topPad - 10}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">${label}</text>`
      );
    }
  }

  // Build legend buckets with exact job count thresholds
  const q1 = Math.max(1, Math.round(maxMetric * 0.25));
  const q2 = Math.max(q1 + 1, Math.round(maxMetric * 0.50));
  const q3 = Math.max(q2 + 1, Math.round(maxMetric * 0.75));
  const legendItems = [
    { color: BLUE_SCALE[0], label: '0' },
    { color: BLUE_SCALE[1], label: `1-${formatCompact(q1)}` },
    { color: BLUE_SCALE[2], label: `${formatCompact(q1)}-${formatCompact(q2)}` },
    { color: BLUE_SCALE[3], label: `${formatCompact(q2)}-${formatCompact(q3)}` },
    { color: BLUE_SCALE[4], label: `${formatCompact(q3)}+` }
  ];

  let legendX = width - 20;
  const legendElements = [];
  for (let i = legendItems.length - 1; i >= 0; i--) {
    const item = legendItems[i];
    const textWidth = item.label.length * 5.6;
    legendX -= textWidth;
    legendElements.unshift(
      `<text x="${legendX}" y="${height - 16}" fill="#142541" fill-opacity="0.7" font-family="${BODY_FONT}" font-size="10">${esc(item.label)}</text>`
    );
    legendX -= 15;
    legendElements.unshift(
      `<rect x="${legendX}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${item.color}"/>`
    );
    legendX -= 10;
  }

  const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg">
  <rect width="${width}" height="${height}" rx="14" fill="#FFFFFF" stroke="#E2E8F0"/>
  <text x="20" y="30" fill="#001840" font-family="${DISPLAY_FONT}" font-size="16" font-weight="800">${esc(totalJobs.toLocaleString('en-US'))} live jobs</text>
  <text x="${width - 20}" y="30" text-anchor="end" fill="#0060F5" font-family="${BODY_FONT}" font-size="12" font-weight="700">Updated ${today}</text>
  ${monthLabels.join('\n  ')}
  <text x="14" y="${topPad + 1 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Mon</text>
  <text x="14" y="${topPad + 3 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Wed</text>
  <text x="14" y="${topPad + 5 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Fri</text>
  ${rects}
  <text x="20" y="${height - 16}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Daily live jobs on getreferjobs.com</text>
  ${legendElements.join('\n  ')}
</svg>\n`;

  fs.mkdirSync(path.dirname(SVG_PATH), { recursive: true });
  fs.writeFileSync(SVG_PATH, svg, 'utf8');
  console.log(`Updated ${SVG_PATH}: ${totalJobs} jobs across ${activeSources} sources.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
