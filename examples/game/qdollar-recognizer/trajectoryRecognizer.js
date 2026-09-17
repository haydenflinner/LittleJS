/**
 * Trajectory recognizer: DTW on stroke curvature sequences.
 * Tracks the direction of travel so that characters with similar shapes
 * but different stroke directions (e.g. "1" vs "9", "3" vs "5") are distinguished.
 *
 * Ported from trajectoryRecognizer.ts. Loads templates from localStorage['spread-gestures'].
 */

const NUM_POINTS = 32;

function euclideanDist(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Resample points to n evenly spaced along connected path. Points with different id are treated as stroke breaks. */
function resamplePoints(points, n) {
  if (points.length < 2) return points.map(p => ({ x: p.x, y: p.y }));
  let totalLen = 0;
  for (let i = 1; i < points.length; i++) {
    if (points[i].id === points[i - 1].id) totalLen += euclideanDist(points[i - 1], points[i]);
  }
  const interval = totalLen / (n - 1);
  if (interval <= 0) return points.map(p => ({ x: p.x, y: p.y }));

  const result = [{ x: points[0].x, y: points[0].y }];
  let pathDist = 0;
  for (let i = 1; i < points.length && result.length < n; i++) {
    if (points[i].id !== points[i - 1].id) continue;
    const d = euclideanDist(points[i - 1], points[i]);
    if (d === 0) continue;
    const segStart = pathDist;
    const segEnd = pathDist + d;
    while (result.length < n) {
      const nextDist = result.length * interval;
      if (nextDist > segEnd) break;
      const t = (nextDist - segStart) / d;
      result.push({
        x: points[i - 1].x + t * (points[i].x - points[i - 1].x),
        y: points[i - 1].y + t * (points[i].y - points[i - 1].y),
      });
    }
    pathDist = segEnd;
  }
  if (result.length < n && points.length > 0) {
    const last = points[points.length - 1];
    result.push({ x: last.x, y: last.y });
  }
  return result;
}

/** Compute turning angle (curvature) at each point. Endpoints reuse their neighbor's value. */
function computeCurvatureSequence(pts) {
  const n = pts.length;
  if (n < 3) return new Array(n).fill(0);
  const curvature = [];
  for (let i = 1; i < n - 1; i++) {
    const v1x = pts[i].x - pts[i - 1].x, v1y = pts[i].y - pts[i - 1].y;
    const v2x = pts[i + 1].x - pts[i].x, v2y = pts[i + 1].y - pts[i].y;
    const a1 = Math.atan2(v1y, v1x), a2 = Math.atan2(v2y, v2x);
    let turn = a2 - a1;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    curvature.push(turn);
  }
  const first = curvature[0] ?? 0;
  const last = curvature[curvature.length - 1] ?? 0;
  return [first, ...curvature, last];
}

function angularDistance(a, b) {
  let d = Math.abs(a - b);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
}

/** DTW distance between two curvature sequences with Sakoe-Chiba band. Normalized by path length. */
function dtwCurvatureDistance(seqA, seqB, band = 0.25) {
  const n = seqA.length, m = seqB.length;
  if (n === 0 || m === 0) return Infinity;
  const r = Math.max(2, Math.floor(Math.min(n, m) * band));
  let prev = new Array(m + 1).fill(Infinity);
  let curr = new Array(m + 1).fill(Infinity);
  prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    curr.fill(Infinity);
    const jMin = Math.max(1, i - r), jMax = Math.min(m, i + r);
    for (let j = jMin; j <= jMax; j++) {
      const cost = angularDistance(seqA[i - 1], seqB[j - 1]);
      curr[j] = cost + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[m] / Math.sqrt(n + m);
}

export class TrajectoryRecognizer {
  constructor() {
    this._templates = [];
    this._distinctNames = new Set();
    this.reloadTemplates();
  }

  reloadTemplates() {
    this._templates = [];
    this._distinctNames = new Set();
    try {
      const raw = localStorage.getItem('spread-gestures');
      if (!raw) return;
      for (const { name, points } of JSON.parse(raw)) {
        if (points.length < 2) continue;
        const resampled = resamplePoints(points, NUM_POINTS);
        const curvature = computeCurvatureSequence(resampled);
        this._templates.push({ name, curvature });
        this._distinctNames.add(name);
      }
    } catch (_) {}
  }

  /** Number of distinct character names trained. */
  get distinctCount() { return this._distinctNames.size; }

  distinctCountMatching(pred) {
    if (typeof pred !== 'function') return this._distinctNames.size;
    let n = 0;
    for (const name of this._distinctNames) if (pred(name)) n++;
    return n;
  }

  RecognizeTopK(points, k) {
    if (points.length < 2 || this._templates.length === 0) return [];
    const resampled = resamplePoints(points, NUM_POINTS);
    const inputCurvature = computeCurvatureSequence(resampled);
    const byName = new Map();
    for (const t of this._templates) {
      const d = dtwCurvatureDistance(inputCurvature, t.curvature);
      const existing = byName.get(t.name);
      if (existing == null || d < existing.distance) byName.set(t.name, { distance: d });
    }
    return [...byName.entries()]
      .map(([name, { distance }]) => ({
        Name: name,
        Distance: distance,
        Score: distance > 0 ? 1 / (1 + distance) : 1,
      }))
      .sort((a, b) => a.Distance - b.Distance)
      .slice(0, k);
  }
}

/**
 * Relative margin between rank-1 and the next distinct character.
 * Larger = clearer win. Scale-invariant so it's comparable across the two recognizers.
 */
export function relativeMargin(matches) {
  const first = matches[0];
  if (!first) return 0;
  const next = matches.find(m => m.Name !== first.Name);
  if (!next || next.Distance <= 0) return 0;
  return (next.Distance - first.Distance) / next.Distance;
}

/**
 * Minimum number of distinct trained characters before trajectory can override $Q.
 * With fewer templates, T's margins are inflated (matching against a tiny set) and
 * untrustworthy — e.g. if only "1" is trained, every stroke scores highest as "1".
 */
const TRAJ_MIN_DISTINCT = 5;

/**
 * Fuse $Q (shape) and trajectory (DTW) results.
 * If both agree, use that name. If one has no match, use the other.
 * If they disagree, pick the recognizer with the larger relative margin (clearer win).
 * Trajectory can only override $Q when it has broad enough coverage (>= TRAJ_MIN_DISTINCT
 * distinct trained characters); otherwise $Q wins all ties.
 *
 * @param {Array} qTop - $Q top matches [{Name, Distance, Score}]
 * @param {Array} trajTop - trajectory top matches [{Name, Distance, Score}]
 * @param {number} trajDistinctCount - number of distinct characters trained in trajectory
 */
export function fuseRecognizerResults(qTop, trajTop, trajDistinctCount = 0) {
  const qName = qTop[0]?.Name;
  const trajName = trajTop[0]?.Name;
  const qOk = qName && qName !== 'No match.';
  const trajOk = trajName && trajName !== 'No match.';
  if (!qOk && !trajOk) return 'No match.';
  if (!qOk) return trajName;
  if (!trajOk) return qName;
  if (qName === trajName) return qName;
  if (trajDistinctCount < TRAJ_MIN_DISTINCT) return qName;  // T too sparse to trust over Q
  return relativeMargin(qTop) >= relativeMargin(trajTop) ? qName : trajName;
}
