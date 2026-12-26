import fs from 'node:fs';
import path from 'node:path';

const HOME_URL = 'https://getreferjobs.com/';
const API_URL = 'https://getreferjobs.com/api/sources';
const HISTORY_PATH = path.resolve('data/daily-history.json');
const SVG_PATH = path.resolve('assets/jobs-heatmap.svg');

const BLUE_SCALE = ['#ebedf0', '#dbeafe', '#93c5fd', '#3b82f6', '#0060f5'];
const DISPLAY_FONT = "'Bricolage Grotesque', 'Sora', 'DM Sans', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const BODY_FONT = "'DM Sans', 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const HEADERS = { 'User-Agent': 'referjobs-maintainer-heatmap/1.0' };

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

function extractAdded24h(html) {
  const spanMatch = html.match(/<span[^>]*\bdata-daily-added-count\b[^>]*>([\s\S]*?)<\/span>/i);
  if (spanMatch) {
    const cleaned = spanMatch[1].replace(/<[^>]*>/g, '').replace(/,/g, '').trim();
    const num = Number(cleaned.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(num) && num >= 0 && cleaned !== '') {
      return Math.round(num);
    }
  }

  const attrMatch = html.match(/\bdata-freshness-counts=(["'])([\s\S]*?)\1/i);
  if (attrMatch) {
    try {
      const rawJson = attrMatch[2]
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
      const parsed = JSON.parse(rawJson);
      const dayVal = Number(parsed?.day);
      if (Number.isFinite(dayVal) && dayVal >= 0) {
        return Math.round(dayVal);
      }
    } catch {
      // Ignore parse error and throw below
    }
  }

  throw new Error('Could not extract daily added count from https://getreferjobs.com/');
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
  const [homeRes, apiRes] = await Promise.all([
    fetch(HOME_URL, { headers: HEADERS }),
    fetch(API_URL, { headers: HEADERS })
  ]);

  if (!homeRes.ok) throw new Error(`HTTP ${homeRes.status} from ${HOME_URL}`);
  if (!apiRes.ok) throw new Error(`HTTP ${apiRes.status} from ${API_URL}`);

  const [html, payload] = await Promise.all([homeRes.text(), apiRes.json()]);
  const added24h = extractAdded24h(html);

  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  const totalJobs = sources.reduce((sum, s) => sum + (Number(s.jobs) || 0), 0);
  const activeSources = sources.filter((s) => (Number(s.jobs) || 0) > 0).length;
  const today = isoDate();

  const history = readJson(HISTORY_PATH, { days: {} });
  if (!history.days || typeof history.days !== 'object') history.days = {};

  history.days[today] = {
    added24h,
    totalJobs,
    activeSources,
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
      const rawVal = entry ? (entry.added24h ?? entry.totalJobs ?? 0) : 0;
      const metric = entry ? Math.max(Number(rawVal) || 0, 1) : 0;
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
  const height = topPad + 7 * step + 48;

  const rects = values
    .filter((v) => !v.future)
    .map((v) => {
      const x = leftPad + v.col * step;
      const y = topPad + v.row * step;
      const fill = colorForValue(v.metric, maxMetric);
      let tip = `${v.key}: no snapshot`;
      if (v.entry) {
        const val = Number(v.entry.added24h ?? v.entry.totalJobs ?? 0);
        const dObj = new Date(`${v.key}T00:00:00Z`);
        const dateLabel = dObj.toLocaleString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
        tip = v.entry.added24h !== undefined
          ? `${val.toLocaleString('en-US')} jobs added on ${dateLabel}.`
          : `${val.toLocaleString('en-US')} live jobs on ${dateLabel}.`;
      }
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

  const trackedDays = Object.keys(history.days).length;
  const subtitle = `${added24h.toLocaleString('en-US')} jobs added (24h) · ${totalJobs.toLocaleString('en-US')} live across ${activeSources} ATS sources · ${trackedDays}d tracked`;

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
  <text x="20" y="30" fill="#001840" font-family="${DISPLAY_FONT}" font-size="15" font-weight="800">ReferJobs Daily Job Drops</text>
  <text x="20" y="47" fill="#142541" fill-opacity="0.78" font-family="${BODY_FONT}" font-size="12">${esc(subtitle)}</text>
  <text x="${width - 20}" y="30" text-anchor="end" fill="#0060F5" font-family="${BODY_FONT}" font-size="12" font-weight="700">Updated ${today}</text>
  ${monthLabels.join('\n  ')}
  <text x="14" y="${topPad + 1 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Mon</text>
  <text x="14" y="${topPad + 3 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Wed</text>
  <text x="14" y="${topPad + 5 * step + 9}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Fri</text>
  ${rects}
  <text x="20" y="${height - 16}" fill="#142541" fill-opacity="0.65" font-family="${BODY_FONT}" font-size="10">Daily jobs added on getreferjobs.com</text>
  ${legendElements.join('\n  ')}
</svg>\n`;

  fs.mkdirSync(path.dirname(SVG_PATH), { recursive: true });
  fs.writeFileSync(SVG_PATH, svg, 'utf8');
  console.log(`Updated ${SVG_PATH}: ${added24h} added (24h), ${totalJobs} live across ${activeSources} sources.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
