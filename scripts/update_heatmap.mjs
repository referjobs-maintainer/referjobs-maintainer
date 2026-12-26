import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://getreferjobs.com/api/sources';
const HISTORY_PATH = path.resolve('data/daily-history.json');
const SVG_PATH = path.resolve('assets/jobs-heatmap.svg');

const BLUE_SCALE = ['#ebedf0', '#dbeafe', '#93c5fd', '#3b82f6', '#1d4ed8'];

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
  const topPad = 68;
  const width = leftPad + totalCols * step + 22;
  const height = topPad + 7 * step + 46;

  const rects = values
    .filter((v) => !v.future)
    .map((v) => {
      const x = leftPad + v.col * step;
      const y = topPad + v.row * step;
      const fill = colorForValue(v.metric, maxMetric);
      const tip = v.entry
        ? `${v.key}: ${v.entry.totalJobs.toLocaleString('en-US')} active jobs`
        : `${v.key}: no snapshot`;
      return `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.5" fill="${fill}"><title>${esc(tip)}</title></rect>`;
    })
    .join('\n  ');

  const monthLabels = [];
  let lastMonth = -1;
  for (let col = 0; col < totalCols; col++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + col * 7);
    const m = d.getUTCMonth();
    if (m !== lastMonth) {
      lastMonth = m;
      const label = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
      monthLabels.push(
        `<text x="${leftPad + col * step}" y="${topPad - 10}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">${label}</text>`
      );
    }
  }

  const trackedDays = Object.keys(history.days).length;
  const deltaText = delta === 0 ? 'steady vs prev' : `${delta > 0 ? '+' : ''}${delta.toLocaleString('en-US')} vs prev`;

  const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg">
  <rect width="${width}" height="${height}" rx="14" fill="#FFFFFF" stroke="#E2E8F0"/>
  <text x="20" y="30" fill="#0F172A" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="15" font-weight="700">ReferJobs Daily Job Activity</text>
  <text x="20" y="47" fill="#475569" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="12">${esc(totalJobs.toLocaleString('en-US'))} live direct ATS jobs across ${activeSources} platforms (${esc(deltaText)}) · ${trackedDays}d tracked</text>
  <text x="${width - 20}" y="30" text-anchor="end" fill="#2563EB" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="12" font-weight="700">Updated ${today}</text>
  ${monthLabels.join('\n  ')}
  <text x="14" y="${topPad + 1 * step + 9}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">Mon</text>
  <text x="14" y="${topPad + 3 * step + 9}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">Wed</text>
  <text x="14" y="${topPad + 5 * step + 9}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">Fri</text>
  ${rects}
  <text x="${width - 134}" y="${height - 16}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">Less</text>
  <rect x="${width - 106}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${BLUE_SCALE[0]}"/>
  <rect x="${width - 91}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${BLUE_SCALE[1]}"/>
  <rect x="${width - 76}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${BLUE_SCALE[2]}"/>
  <rect x="${width - 61}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${BLUE_SCALE[3]}"/>
  <rect x="${width - 46}" y="${height - 25}" width="11" height="11" rx="2.5" fill="${BLUE_SCALE[4]}"/>
  <text x="${width - 30}" y="${height - 16}" fill="#64748B" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="10">More</text>
</svg>\n`;

  fs.mkdirSync(path.dirname(SVG_PATH), { recursive: true });
  fs.writeFileSync(SVG_PATH, svg, 'utf8');
  console.log(`Updated ${SVG_PATH}: ${totalJobs} jobs across ${activeSources} sources.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
