/**
 * Pure geometry, 24h schedule layout, time-drag math, and rich-text tag extraction
 * for STAGE//OS Calendar and Tag Manager. Zero DOM dependencies for unit testing.
 */

export const HOUR_HEIGHT = 52;
export const DAY_MINUTES = 24 * 60;

export function parseHHMM(str) {
  const m = String(str || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

export function formatHHMM(totalMinutes) {
  const clamped = Math.max(0, Math.min(DAY_MINUTES - 1, Math.round(Number(totalMinutes) || 0)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function snapMinutes(minutes, step = 15) {
  const s = Math.max(1, Number(step) || 15);
  const raw = Math.round((Number(minutes) || 0) / s) * s;
  return Math.max(0, Math.min(DAY_MINUTES - s, raw));
}

export function formatDurationLabel(durationMin) {
  const d = Math.max(0, Math.round(Number(durationMin) || 0));
  if (!d) return "";
  const h = Math.floor(d / 60);
  const m = d % 60;
  if (h > 0 && m > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (h > 0) return `${h}h`;
  return `${m}min`;
}

/**
 * Computes vertical position & height on a 24h time grid from start/end HH:MM strings.
 * Scales block height directly with duration while preserving a minimum readable height.
 */
export function computeTimeBlockGeometry({
  startTime,
  endTime,
  hourHeight = HOUR_HEIGHT,
  defaultDurationMin = 60,
  minHeightPx = 24
}) {
  const parsedStart = parseHHMM(startTime);
  if (parsedStart === null) return null;

  const parsedEnd = parseHHMM(endTime);
  let durationMin = defaultDurationMin;
  if (parsedEnd !== null) {
    if (parsedEnd > parsedStart) {
      durationMin = parsedEnd - parsedStart;
    } else if (parsedEnd === parsedStart) {
      durationMin = Math.max(15, defaultDurationMin);
    } else {
      // Crosses midnight: fill until end of day on the start day
      durationMin = Math.max(30, DAY_MINUTES - parsedStart);
    }
  }

  const endMin = Math.min(DAY_MINUTES, parsedStart + Math.max(15, durationMin));
  const clampedDuration = Math.max(15, endMin - parsedStart);
  const topPx = (parsedStart / 60) * hourHeight;
  const heightPx = Math.max(minHeightPx, (clampedDuration / 60) * hourHeight);

  return {
    startMin: parsedStart,
    endMin,
    durationMin: clampedDuration,
    topPx,
    heightPx
  };
}

/**
 * Assigns non-overlapping side-by-side column lanes ({ colIndex, colCount })
 * to a list of timed blocks ({ id, startMin, endMin, ... }) within the same day.
 */
export function layoutOverlappingBlocks(blocks) {
  if (!Array.isArray(blocks) || !blocks.length) return [];
  const sorted = blocks
    .map(b => ({ ...b }))
    .sort((a, b) => a.startMin - b.startMin || (b.endMin - b.startMin) - (a.endMin - a.startMin));

  const clusters = [];
  let currentCluster = [];
  let clusterEnd = -1;

  for (const item of sorted) {
    if (!currentCluster.length || item.startMin < clusterEnd) {
      currentCluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterEnd = item.endMin;
    }
  }
  if (currentCluster.length) clusters.push(currentCluster);

  const positioned = [];
  for (const cluster of clusters) {
    const laneEnds = [];
    for (const item of cluster) {
      let assigned = -1;
      for (let i = 0; i < laneEnds.length; i++) {
        if (laneEnds[i] <= item.startMin) {
          assigned = i;
          laneEnds[i] = item.endMin;
          break;
        }
      }
      if (assigned === -1) {
        assigned = laneEnds.length;
        laneEnds.push(item.endMin);
      }
      item.colIndex = assigned;
    }
    const colCount = Math.max(1, laneEnds.length);
    for (const item of cluster) {
      item.colCount = colCount;
      positioned.push(item);
    }
  }

  return positioned;
}

/**
 * Converts a pointer Y offset inside a 24h day column into snapped minutes [0..1425].
 */
export function computeDropMinutesFromY(offsetY, hourHeight = HOUR_HEIGHT, step = 15) {
  const safeY = Math.max(0, Math.min(24 * hourHeight, Number(offsetY) || 0));
  const rawMinutes = (safeY / hourHeight) * 60;
  return snapMinutes(rawMinutes, step);
}

/**
 * Shifts an item to a new start time (in minutes) while preserving its original duration.
 */
export function shiftEventTimePreservingDuration(startTime, endTime, newStartMin, defaultDurationMin = 60) {
  const oldStart = parseHHMM(startTime);
  const oldEnd = parseHHMM(endTime);
  const hasExplicitEnd = oldStart !== null && oldEnd !== null && oldEnd > oldStart;
  const durationMin = hasExplicitEnd ? (oldEnd - oldStart) : Math.max(15, defaultDurationMin);

  const clampedStart = Math.max(0, Math.min(DAY_MINUTES - 15, Math.round(Number(newStartMin) || 0)));
  const clampedEnd = Math.min(DAY_MINUTES - 1, clampedStart + durationMin);

  return {
    time: formatHHMM(clampedStart),
    endTime: formatHHMM(clampedEnd),
    durationMin: Math.max(15, clampedEnd - clampedStart)
  };
}

function decodeBasicEntities(str) {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

/**
 * Extracts tags from rich-text HTML or plain text:
 * 1) Mentions inserted via `#` autocomplete: `<span class="rt-mention" data-mention-type="tag" data-mention-label="...">`
 * 2) Plain inline `#hashtags` (ignoring CSS hex colors like `#fff` or `#00f0b5`).
 */
export function extractTagsFromRichText(raw) {
  const html = String(raw || "");
  if (!html.trim()) return [];

  const out = [];
  const seen = new Set();
  const pushTag = (candidate) => {
    const clean = decodeBasicEntities(String(candidate || "")).trim().replace(/^#+/, "").trim();
    if (!clean || clean.length > 50) return;
    if (/^[0-9a-f]{3}$|^[0-9a-f]{6}$|^[0-9a-f]{8}$/i.test(clean)) return;
    const low = clean.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  };

  // 1. Capture rich-text mention spans whose type is "tag" (even when `#` prefix was stripped!)
  const spanRx = /<span\b[^>]*data-mention-type=["']tag["'][^>]*>([\s\S]*?)<\/span>/gi;
  let sm;
  while ((sm = spanRx.exec(html)) !== null) {
    const fullTag = sm[0];
    const lblMatch = fullTag.match(/data-mention-label=["']([^"']+)["']/i)
      || fullTag.match(/data-mention-id=["']([^"']+)["']/i);
    if (lblMatch && lblMatch[1]) {
      pushTag(lblMatch[1]);
    } else if (sm[1]) {
      pushTag(sm[1].replace(/<[^>]+>/g, ""));
    }
  }

  // 2. Capture plain inline `#hashtags` from stripped text
  const plain = decodeBasicEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  if (plain.includes("#")) {
    const rx = /(?:^|[\s([{"',;:!?])#([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9_-]{0,48})/g;
    let m;
    while ((m = rx.exec(plain)) !== null) {
      pushTag(m[1]);
    }
  }

  return out;
}

export function mergeUniqueTags(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = String(raw || "").trim().replace(/^#+/, "").trim();
      if (!clean) continue;
      const low = clean.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        out.push(clean);
      }
    }
  }
  return out;
}
