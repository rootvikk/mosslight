import { Rng, clamp, lerp, makeValueNoise, makeSimplexNoise, fbm } from './rng.ts';
import { closedPath, smoothstep } from './brush.ts';
import { PAL_INT } from './palette.ts';
import { SpatialGrid } from './spatial.ts';
import type {
  BiomeWeights,
  DirtPath,
  Flotsam,
  Prop,
  PropType,
  RegionKind,
  River,
  RiverEdgePoint,
  Sparkle,
  SparkleKind,
  Vec2,
  WaterMask,
  World,
} from './types.ts';

export const WORLD_W = 6600;
export const WORLD_H = 6600;

// Low-frequency macro-biome noise fields (deterministic across calls).
const biomeMoistureNoise = makeSimplexNoise(1013);
const biomeHeatNoise = makeSimplexNoise(2029);

export function regionAt(x: number, y: number): RegionKind {
  // Keep central spawn corridor as Sunlit Oak Meadow
  if (Math.hypot(x - WORLD_W * 0.5, y - WORLD_H * 0.5) < 760) {
    return 'meadow';
  }
  // Wide Lily Pond & lower river basin -> Willow & Fern Marsh
  if (Math.hypot(x - 4250, y - 4050) < 920) {
    return 'marsh';
  }

  // Low-frequency Simplex fbm (~1800px macro regions)
  const moisture = fbm(biomeMoistureNoise, x * 0.00042 + 4.1, y * 0.00042 + 1.7, 3, 2.0, 0.5);
  const heat = fbm(biomeHeatNoise, x * 0.00038 + 9.3, y * 0.00038 + 6.4, 3, 2.0, 0.5);

  if (moisture > 0.58) {
    return heat > 0.5 ? 'marsh' : 'woods';
  }
  if (moisture < 0.41 && heat > 0.48) {
    return 'scrubland';
  }
  if (heat < 0.43 && moisture > 0.47) {
    return 'woods';
  }
  return 'meadow';
}

export function biomeWeightsAt(x: number, y: number): BiomeWeights {
  const moisture = fbm(biomeMoistureNoise, x * 0.00042 + 4.1, y * 0.00042 + 1.7, 3, 2.0, 0.5);
  const heat = fbm(biomeHeatNoise, x * 0.00038 + 9.3, y * 0.00038 + 6.4, 3, 2.0, 0.5);

  const hiMoist = smoothstep(0.51, 0.65, moisture);
  const warmSplit = smoothstep(0.43, 0.57, heat);
  let marsh = hiMoist * warmSplit;
  const woodsHighMoist = hiMoist * (1 - warmSplit);
  const woodsCool = smoothstep(0.5, 0.36, heat) * smoothstep(0.4, 0.54, moisture);
  let woods = Math.max(woodsHighMoist, woodsCool);
  let scrubland = smoothstep(0.48, 0.34, moisture) * smoothstep(0.41, 0.55, heat);

  const sumNonMeadow = marsh + woods + scrubland;
  let meadow: number;
  if (sumNonMeadow > 1) {
    const inv = 1 / sumNonMeadow;
    marsh *= inv;
    woods *= inv;
    scrubland *= inv;
    meadow = 0;
  } else {
    meadow = 1 - sumNonMeadow;
  }

  // Smoothly blend Lily Pond basin toward marsh and central spawn toward meadow
  const pondForce = 1 - smoothstep(720, 1140, Math.hypot(x - 4250, y - 4050));
  if (pondForce > 0) {
    meadow = lerp(meadow, 0, pondForce);
    woods = lerp(woods, 0, pondForce);
    marsh = lerp(marsh, 1, pondForce);
    scrubland = lerp(scrubland, 0, pondForce);
  }

  const spawnForce = 1 - smoothstep(560, 960, Math.hypot(x - WORLD_W * 0.5, y - WORLD_H * 0.5));
  if (spawnForce > 0) {
    meadow = lerp(meadow, 1, spawnForce);
    woods = lerp(woods, 0, spawnForce);
    marsh = lerp(marsh, 0, spawnForce);
    scrubland = lerp(scrubland, 0, spawnForce);
  }

  return { meadow, woods, marsh, scrubland };
}

// Catmull-Rom through control points, densely sampled.
function catmullRom(ctrl: Vec2[], samplesPerSeg = 24): Vec2[] {
  const p = [ctrl[0], ...ctrl, ctrl[ctrl.length - 1]];
  const out: Vec2[] = [];
  for (let i = 1; i < p.length - 2; i++) {
    const p0 = p[i - 1];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[i + 2];
    for (let j = 0; j < samplesPerSeg; j++) {
      const t = j / samplesPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push({
        x:
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y:
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  out.push(ctrl[ctrl.length - 1]);
  return out;
}

// Width profile along the river: wide enough for boating across the whole
// course, expanding into a broad ~700px Lily Pond basin.
const WIDTH_PROFILE = [
  220, 260, 300, 340, 370, 350, 370, 390, 370, 360, 390, 460, 640, 700, 600, 420, 360, 330, 350,
];

function widthAt(t: number): number {
  const n = WIDTH_PROFILE.length - 1;
  const f = clamp(t, 0, 1) * n;
  const i = Math.floor(f);
  const a = WIDTH_PROFILE[i];
  const b = WIDTH_PROFILE[Math.min(i + 1, n)];
  const k = f - i;
  return a + (b - a) * (k * k * (3 - 2 * k));
}

function buildRiver(): River {
  const ctrl: Vec2[] = [
    { x: -160, y: 900 },
    { x: 320, y: 1120 },
    { x: 820, y: 1060 },
    { x: 1240, y: 1380 },
    { x: 1580, y: 1720 },
    { x: 1960, y: 1620 },
    { x: 2340, y: 1940 },
    { x: 2620, y: 2380 },
    { x: 2880, y: 2820 },
    { x: 3020, y: 3180 },
    { x: 3040, y: 3520 },
    { x: 3340, y: 3820 },
    { x: 3780, y: 3940 },
    { x: 4240, y: 4040 },
    { x: 4680, y: 4160 },
    { x: 5040, y: 4460 },
    { x: 5360, y: 4840 },
    { x: 5720, y: 5180 },
    { x: 6160, y: 5520 },
    { x: 6760, y: 5800 },
  ];

  const center = catmullRom(ctrl);
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  const edge: RiverEdgePoint[] = [];

  // Noise-displaced banks. Without this the stream reads as a clean ribbon
  // instead of something water carved out of the ground.
  const wob = makeValueNoise(4242);
  const wobble = (x: number, y: number): number =>
    (fbm(wob, x * 0.0055, y * 0.0055, 3) - 0.5) * 64 +
    (fbm(wob, x * 0.031, y * 0.031, 2) - 0.5) * 16;

  for (let i = 0; i < center.length; i++) {
    const t = i / (center.length - 1);
    const w = widthAt(t);
    const p = center[i];
    // Smooth the centerline tangent over ±8 samples so inner-bend normals
    // rotate gradually instead of whipping around tight control bends.
    const q = center[Math.min(i + 8, center.length - 1)];
    const r = center[Math.max(i - 8, 0)];

    let dx = q.x - r.x;
    let dy = q.y - r.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const nx = -dy;
    const ny = dx;

    const halfL = Math.max(26, w * 0.5 + wobble(p.x, p.y));
    const halfR = Math.max(26, w * 0.5 + wobble(p.x + 900, p.y + 400));

    left.push({ x: p.x + nx * halfL, y: p.y + ny * halfL });
    right.push({ x: p.x - nx * halfR, y: p.y - ny * halfR });
  }

  unfoldBank(left);
  unfoldBank(right);

  for (let i = 0; i < center.length; i++) {
    const q = left[Math.min(i + 1, left.length - 1)];
    const r = left[Math.max(i - 1, 0)];
    let ldx = q.x - r.x;
    let ldy = q.y - r.y;
    const llen = Math.hypot(ldx, ldy) || 1;
    ldx /= llen;
    ldy /= llen;

    const rq = right[Math.min(i + 1, right.length - 1)];
    const rr = right[Math.max(i - 1, 0)];
    let rdx = rq.x - rr.x;
    let rdy = rq.y - rr.y;
    const rlen = Math.hypot(rdx, rdy) || 1;
    rdx /= rlen;
    rdy /= rlen;

    edge.push({ x: left[i].x, y: left[i].y, nx: -ldy, ny: ldx });
    edge.push({ x: right[i].x, y: right[i].y, nx: rdy, ny: -rdx });
  }

  const ring = [...left, ...right.slice().reverse()];
  return { ring, left, right, edge, center, path: closedPath(ring) };
}

function segIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): Vec2 | null {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const cdx = d.x - c.x;
  const cdy = d.y - c.y;
  const denom = abx * cdy - aby * cdx;
  if (Math.abs(denom) < 1e-6) return null;
  const acx = c.x - a.x;
  const acy = c.y - a.y;
  const t = (acx * cdy - acy * cdx) / denom;
  const u = (acx * aby - acy * abx) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { x: a.x + abx * t, y: a.y + aby * t };
  }
  return null;
}

/**
 * Remove self-intersections, tight protruding tongues/pinches, and sharp cusps
 * along river banks while preserving vertex count for `riverPoint()`.
 */
function unfoldBank(pts: Vec2[]): void {
  const n = pts.length;
  for (let pass = 0; pass < 8; pass++) {
    let fixedAny = false;

    // 1. Unfold self-intersecting loops and narrow peninsula pinches
    for (let a = 0; a < n - 4; a++) {
      const maxB = Math.min(n - 2, a + 70);
      let spanEnd = -1;
      let hitPt: Vec2 | null = null;

      // Prefer true segment crossings first
      for (let b = maxB; b >= a + 2; b--) {
        const hit = segIntersect(pts[a], pts[a + 1], pts[b], pts[b + 1]);
        if (hit) {
          spanEnd = b + 1;
          hitPt = hit;
          break;
        }
      }

      // Otherwise check for narrow U-turn peninsulas/pinches (arcLen >> chord)
      if (spanEnd === -1) {
        let arcLen =
          Math.hypot(pts[a + 1].x - pts[a].x, pts[a + 1].y - pts[a].y) +
          Math.hypot(pts[a + 2].x - pts[a + 1].x, pts[a + 2].y - pts[a + 1].y) +
          Math.hypot(pts[a + 3].x - pts[a + 2].x, pts[a + 3].y - pts[a + 2].y);
        for (let b = a + 4; b <= Math.min(n - 1, a + 55); b++) {
          arcLen += Math.hypot(pts[b].x - pts[b - 1].x, pts[b].y - pts[b - 1].y);
          const chord = Math.hypot(pts[b].x - pts[a].x, pts[b].y - pts[a].y);
          if (chord < 115 && arcLen > Math.max(24, chord * 1.42)) {
            spanEnd = b;
          }
        }
      }

      if (spanEnd !== -1) {
        const span = spanEnd - a;
        if (hitPt) {
          for (let k = a + 1; k < spanEnd; k++) {
            const frac = (k - a) / span;
            if (frac < 0.5) {
              const t = frac * 2;
              pts[k] = { x: lerp(pts[a].x, hitPt.x, t), y: lerp(pts[a].y, hitPt.y, t) };
            } else {
              const t = (frac - 0.5) * 2;
              pts[k] = { x: lerp(hitPt.x, pts[spanEnd].x, t), y: lerp(hitPt.y, pts[spanEnd].y, t) };
            }
          }
        } else {
          for (let k = a + 1; k < spanEnd; k++) {
            const t = (k - a) / span;
            pts[k] = {
              x: lerp(pts[a].x, pts[spanEnd].x, t),
              y: lerp(pts[a].y, pts[spanEnd].y, t),
            };
          }
        }
        for (let s = 0; s < 3; s++) {
          for (let k = Math.max(1, a - 2); k <= Math.min(n - 2, spanEnd + 2); k++) {
            pts[k] = {
              x: (pts[k - 1].x + pts[k].x * 2 + pts[k + 1].x) * 0.25,
              y: (pts[k - 1].y + pts[k].y * 2 + pts[k + 1].y) * 0.25,
            };
          }
        }
        fixedAny = true;
        a = spanEnd;
      }
    }

    // 2. Relax any remaining sharp local creases or bunched-up vertices
    for (let s = 0; s < 4; s++) {
      for (let i = 1; i < n - 1; i++) {
        const v1x = pts[i].x - pts[i - 1].x;
        const v1y = pts[i].y - pts[i - 1].y;
        const v2x = pts[i + 1].x - pts[i].x;
        const v2y = pts[i + 1].y - pts[i].y;
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        const cos = l1 > 0.5 && l2 > 0.5 ? (v1x * v2x + v1y * v2y) / (l1 * l2) : -1;
        if (cos < 0.8 || l1 < 5 || l2 < 5) {
          pts[i] = {
            x: (pts[i - 1].x + pts[i].x * 2 + pts[i + 1].x) * 0.25,
            y: (pts[i - 1].y + pts[i].y * 2 + pts[i + 1].y) * 0.25,
          };
          fixedAny = true;
        }
      }
    }

    if (!fixedAny) break;
  }
}

// Low-res occupancy grid so placement queries are cheap.
function buildMask(path: Path2D): WaterMask {
  const scale = 4;
  const w = Math.ceil(WORLD_W / scale);
  const h = Math.ceil(WORLD_H / scale);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.scale(1 / scale, 1 / scale);
  g.fillStyle = '#fff';
  g.fill(path);
  const data = g.getImageData(0, 0, w, h).data;

  return {
    w,
    h,
    at(x: number, y: number): boolean {
      const px = Math.floor(x / scale);
      const py = Math.floor(y / scale);
      if (px < 0 || py < 0 || px >= w || py >= h) return false;
      return data[(py * w + px) * 4 + 3] > 128;
    },
  };
}

interface PlacedItem {
  type: PropType;
  x: number;
  y: number;
  scale: number;
}

function nearestPointOnPoints(pts: readonly Vec2[], target: Vec2): Vec2 {
  let bestPt = pts[0];
  let bestD2 = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = clamp(((target.x - a.x) * dx + (target.y - a.y) * dy) / len2, 0, 1);
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d2 = (px - target.x) * (px - target.x) + (py - target.y) * (py - target.y);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestPt = { x: px, y: py };
    }
  }
  return bestPt;
}

function buildDirtPaths(river: River, mask: WaterMask, rng: Rng): DirtPath[] {
  const wobble = makeSimplexNoise(7331);
  const makeWindingPath = (waypoints: Vec2[], width: number): DirtPath => {
    const raw = catmullRom(waypoints, 18);
    const points: Vec2[] = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      const prev = raw[Math.max(0, i - 1)];
      const next = raw[Math.min(raw.length - 1, i + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      // Taper wobble near endpoints so bank approaches and junctions align cleanly
      const endFade = Math.min(i / 10, (raw.length - 1 - i) / 10, 1);
      const offset = (fbm(wobble, p.x * 0.0022, p.y * 0.0022, 2) - 0.5) * 95 * endFade;
      const px = clamp(p.x + nx * offset, 120, WORLD_W - 120);
      const py = clamp(p.y + ny * offset, 120, WORLD_H - 120);
      if (mask.at(px, py)) {
        points.push({ x: p.x, y: p.y });
      } else {
        points.push({ x: px, y: py });
      }
    }
    return { points, width };
  };

  const midIdx = Math.floor(river.center.length * 0.45);
  const leftBank = river.left[midIdx];
  const rightBank = river.right[midIdx];
  const westAnchor = leftBank.x <= rightBank.x ? leftBank : rightBank;
  const eastAnchor = leftBank.x > rightBank.x ? leftBank : rightBank;

  // West bank winding path connecting northwest, central-west, and southwest clearings
  const westMain = makeWindingPath(
    [
      { x: westAnchor.x - 36, y: westAnchor.y },
      { x: westAnchor.x - 260, y: westAnchor.y + 40 },
      { x: 2150, y: 3420 },
      { x: 1520, y: 3820 },
      { x: 1080, y: 4520 },
    ],
    44 + rng.range(-3, 3)
  );

  // Snap fork start onto westMain's wobbled centerline so the junction merges cleanly
  const westFork = nearestPointOnPoints(westMain.points, { x: 2150, y: 3420 });
  const westNorthSpur = makeWindingPath(
    [
      westFork,
      { x: 1750, y: 2780 },
      { x: 1180, y: 2280 },
      { x: 760, y: 1750 },
    ],
    36
  );

  // East bank winding path connecting central-east to eastern & southern clearings
  const eastMain = makeWindingPath(
    [
      { x: eastAnchor.x + 36, y: eastAnchor.y },
      { x: eastAnchor.x + 280, y: eastAnchor.y - 35 },
      { x: 3920, y: 3060 },
      { x: 4760, y: 2680 },
      { x: 5480, y: 2150 },
    ],
    44
  );

  // Snap fork start onto eastMain's wobbled centerline so the junction merges cleanly
  const eastFork = nearestPointOnPoints(eastMain.points, { x: 3920, y: 3060 });
  const eastSouthSpur = makeWindingPath(
    [
      eastFork,
      { x: 4480, y: 3380 },
      { x: 5180, y: 3920 },
      { x: 5620, y: 4680 },
    ],
    36
  );

  return [westMain, westNorthSpur, eastMain, eastSouthSpur];
}

function biomeVariant(type: PropType, reg: RegionKind, rng: Rng): number {
  const flip = rng.chance(0.5);
  if (type === 'tree') {
    // 0,4=type1(oak), 1,5=type2(round), 2,6=type3(willow/tall), 3,7=type4(tall)
    const pool =
      reg === 'meadow'
        ? [0, 0, 1, 1, 2]
        : reg === 'marsh'
          ? [2, 2, 3, 3, 1]
          : reg === 'scrubland'
            ? [0, 1, 0]
            : [1, 2, 3, 0, 2, 3];
    return rng.pick(pool) + (flip ? 4 : 0);
  }
  if (type === 'bush') {
    // 0,4=bush1, 1,5=bush2, 2,6=bush3, 3,7=bush4
    const pool =
      reg === 'meadow'
        ? [0, 1, 0, 2]
        : reg === 'marsh'
          ? [2, 3, 2, 0]
          : reg === 'scrubland'
            ? [1, 3, 1]
            : [0, 2, 3, 1];
    return rng.pick(pool) + (flip ? 4 : 0);
  }
  if (type === 'plant') {
    // 0,5=plant1, 1,6=plant2(tall fern), 2,7=plant3(fern), 3,8=plant4(shrub), 4,9=plant5(low)
    const pool =
      reg === 'marsh'
        ? [0, 1, 1, 2, 2]
        : reg === 'woods'
          ? [1, 2, 2, 3]
          : reg === 'scrubland'
            ? [3, 4, 4, 3]
            : [0, 2, 3, 4];
    return rng.pick(pool) + (flip ? 5 : 0);
  }
  if (type === 'stone') {
    const pool = reg === 'scrubland' ? [0, 1, 2, 2] : [0, 1, 1, 2];
    return rng.pick(pool) + (flip ? 3 : 0);
  }
  return rng.int(0, 119);
}

function scatterProps(
  river: River,
  mask: WaterMask,
  rng: Rng,
  startPos: Vec2
): { props: Prop[]; paths: DirtPath[] } {
  const props: Prop[] = [];
  const placedGrid = new SpatialGrid<PlacedItem>(256);

  const areaRatio = (WORLD_W * WORLD_H) / (2200 * 2200);
  const riverRatio = river.center.length / 220;

  // --- winding dirt paths connecting clearings ---------------------------
  const paths = buildDirtPaths(river, mask, rng);
  const pathGrid = new SpatialGrid<{ x: number; y: number; r: number }>(256);
  for (const path of paths) {
    for (const pt of path.points) {
      pathGrid.insert(pt.x, pt.y, { x: pt.x, y: pt.y, r: path.width * 0.72 });
    }
  }
  const onPath = (x: number, y: number, extraPad = 0): boolean => {
    const nearby = pathGrid.queryRadius(x, y, 60 + extraPad);
    for (const p of nearby) {
      const dx = p.x - x;
      const dy = p.y - y;
      const rr = p.r + extraPad;
      if (dx * dx + dy * dy < rr * rr) return true;
    }
    return false;
  };

  // --- noise fields for clearings & organic clustering ---------------------
  const clearingNoise = makeSimplexNoise(3301);
  const groveNoise = makeSimplexNoise(5507);

  // Returns [0, 1] where >= 0.52 is open meadow clearing (~45% of map).
  const clearingScore = (x: number, y: number): number => {
    // Keep spawn open
    if (Math.hypot(x - startPos.x, y - startPos.y) < 280) return 1.0;
    const reg = regionAt(x, y);
    const base = fbm(clearingNoise, x * 0.0011 + 2.3, y * 0.0011 + 7.1, 3, 2.0, 0.5);
    const biomeBias =
      reg === 'meadow' ? 0.09 : reg === 'scrubland' ? 0.05 : reg === 'marsh' ? -0.05 : -0.11;
    return clamp(base + biomeBias, 0, 1);
  };
  const isClearing = (x: number, y: number): boolean => clearingScore(x, y) >= 0.51;
  const groveDensity = (x: number, y: number): number =>
    fbm(groveNoise, x * 0.0024 + 5.7, y * 0.0024 + 1.9, 3, 2.0, 0.5);

  const onLand = (x: number, y: number): boolean =>
    x > 40 && y > 40 && x < WORLD_W - 40 && y < WORLD_H - 40 && !mask.at(x, y);
  const nearWater = (x: number, y: number, r = 30): boolean =>
    !mask.at(x, y) &&
    (mask.at(x + r, y) || mask.at(x - r, y) || mask.at(x, y + r) || mask.at(x, y - r));
  const inDeepWater = (x: number, y: number, r = 22): boolean =>
    mask.at(x, y) &&
    mask.at(x + r, y) &&
    mask.at(x - r, y) &&
    mask.at(x, y + r) &&
    mask.at(x, y - r);
  const dryLand = (x: number, y: number, r = 30): boolean =>
    onLand(x, y) &&
    !mask.at(x + r, y) && !mask.at(x - r, y) &&
    !mask.at(x, y + r) && !mask.at(x, y - r) &&
    !mask.at(x + r * 0.7, y + r * 0.7) && !mask.at(x - r * 0.7, y + r * 0.7) &&
    !mask.at(x + r * 0.7, y - r * 0.7) && !mask.at(x - r * 0.7, y - r * 0.7);

  // Footprint collision radii for every prop type (keeps trunks & bases distinct)
  const FOOTPRINT_RADIUS: Record<PropType, number> = {
    tree: 46,
    bush: 34,
    stone: 32,
    stump: 24,
    plant: 18,
    mushroom: 14,
    reed: 12,
    lily: 15,
    flower: 10,
    pebble: 9,
  };

  // Max sprite bounding box (half-width, upward height at scale 1) for land-only props
  // anchored at bottom-center (0.5, 1), so no part of the sprite sits in or overhangs water.
  const SPRITE_DRY_BOUNDS: Partial<Record<PropType, { hw: number; h: number }>> = {
    stone: { hw: 65, h: 113 },
    bush: { hw: 96, h: 139 },
    plant: { hw: 56, h: 129 },
    mushroom: { hw: 40, h: 69 },
    stump: { hw: 25, h: 53 },
    flower: { hw: 29, h: 50 },
  };

  const spriteOnDryLand = (type: PropType, x: number, y: number, scale: number): boolean => {
    const bounds = SPRITE_DRY_BOUNDS[type];
    if (!bounds) return true;
    const hw = bounds.hw * scale + 6;
    const h = bounds.h * scale + 6;
    for (const fx of [-0.9, -0.45, 0, 0.45, 0.9]) {
      for (const fy of [0.05, -0.3, -0.65, -0.95]) {
        if (mask.at(x + fx * hw, y + fy * h)) return false;
      }
    }
    return true;
  };

  // Type-aware overlap & intentional layering check
  const canPlace = (type: PropType, x: number, y: number, scale: number): boolean => {
    if (!spriteOnDryLand(type, x, y, scale)) return false;
    const rA = FOOTPRINT_RADIUS[type] * scale;
    const nearby = placedGrid.queryRadius(x, y, 140);
    for (const p of nearby) {
      const dx = x - p.x;
      const dy = y - p.y;
      const rB = FOOTPRINT_RADIUS[p.type] * p.scale;
      const sumR = rA + rB;

      // Intentional front-layering: bushes/plants/mushrooms may sit slightly in front of a tree trunk
      // without overlapping the trunk base itself.
      if (type === 'bush' && p.type === 'tree') {
        const inFront = dy >= 16 && dy <= 56 && Math.abs(dx) < 58;
        const minR = inFront ? 54 * ((scale + p.scale) * 0.5) : sumR;
        if (dx * dx + (dy * 1.25) * (dy * 1.25) < minR * minR) return false;
        continue;
      }
      if (type === 'tree' && p.type === 'bush') {
        const inFront = -dy >= 16 && -dy <= 56 && Math.abs(dx) < 58;
        const minR = inFront ? 54 * ((scale + p.scale) * 0.5) : sumR;
        if (dx * dx + (dy * 1.25) * (dy * 1.25) < minR * minR) return false;
        continue;
      }
      if ((type === 'plant' || type === 'mushroom') && p.type === 'tree') {
        const inFront = dy >= 12 && dy <= 44;
        const minR = inFront ? Math.max(32, sumR * 0.62) : sumR * 0.92;
        if (dx * dx + (dy * 1.3) * (dy * 1.3) < minR * minR) return false;
        continue;
      }

      // Standard elliptical footprint check for all other pairs (prevents mashed trunks/bases)
      if (dx * dx + (dy * 1.35) * (dy * 1.35) < sumR * sumR) return false;
    }
    return true;
  };

  interface GroveTheme {
    treeTypes: readonly number[];
    bushTypes: readonly number[];
    plantTypes: readonly number[];
    hasBushes: boolean;
    hasPlants: boolean;
    hasMushrooms: boolean;
  }

  const pickGroveTheme = (reg: RegionKind): GroveTheme => {
    if (reg === 'meadow') {
      return rng.chance(0.55)
        ? {
            // Oak + Fern cluster
            treeTypes: [0, 1],
            bushTypes: [0],
            plantTypes: [0, 2],
            hasBushes: rng.chance(0.45),
            hasPlants: true,
            hasMushrooms: false,
          }
        : {
            // Oak + Flowering Bush cluster
            treeTypes: [0],
            bushTypes: [0, 1],
            plantTypes: [4],
            hasBushes: true,
            hasPlants: rng.chance(0.35),
            hasMushrooms: false,
          };
    }
    if (reg === 'marsh') {
      return rng.chance(0.58)
        ? {
            // Willow + Fern cluster
            treeTypes: [2, 3],
            bushTypes: [2],
            plantTypes: [1, 2],
            hasBushes: rng.chance(0.5),
            hasPlants: true,
            hasMushrooms: false,
          }
        : {
            // Willow + Mushroom cluster
            treeTypes: [2],
            bushTypes: [3],
            plantTypes: [1],
            hasBushes: false,
            hasPlants: rng.chance(0.35),
            hasMushrooms: true,
          };
    }
    if (reg === 'woods') {
      return rng.chance(0.5)
        ? {
            // Deep Oak + Mushroom cluster
            treeTypes: [1, 2],
            bushTypes: [0, 3],
            plantTypes: [2],
            hasBushes: rng.chance(0.4),
            hasPlants: false,
            hasMushrooms: true,
          }
        : {
            // Tall Woods + Fern & Bush cluster
            treeTypes: [2, 3],
            bushTypes: [2, 3],
            plantTypes: [1, 2],
            hasBushes: true,
            hasPlants: true,
            hasMushrooms: false,
          };
    }
    // Scrubland
    return {
      treeTypes: [0, 1],
      bushTypes: [1],
      plantTypes: [3, 4],
      hasBushes: true,
      hasPlants: true,
      hasMushrooms: false,
    };
  };

  const place = (
    type: PropType,
    x: number,
    y: number,
    scale: number,
    reg: RegionKind,
    variantOverride?: number
  ): boolean => {
    if (!canPlace(type, x, y, scale)) return false;
    placedGrid.insert(x, y, { type, x, y, scale });
    props.push({
      type,
      x,
      y,
      scale,
      variant: variantOverride ?? biomeVariant(type, reg, rng),
      phase: rng.range(0, Math.PI * 2),
      swaySpeed: rng.range(0.55, 1.05),
    });
    return true;
  };

  // --- 1. Noise-based Tree Groves (each grove has 1-2 tree types & 1-2 ground plants) ---
  const treeAnchors: { x: number; y: number; reg: RegionKind; scale: number; theme: GroveTheme }[] = [];
  const groveCenters: { x: number; y: number; reg: RegionKind; theme: GroveTheme }[] = [];
  const groveCandidates = Math.round(135 * areaRatio);

  for (let i = 0; i < groveCandidates; i++) {
    const gx = rng.range(240, WORLD_W - 240);
    const gy = rng.range(240, WORLD_H - 240);
    if (!dryLand(gx, gy, 55) || onPath(gx, gy, 48)) continue;

    const reg = regionAt(gx, gy);
    if (clearingScore(gx, gy) >= 0.51) continue;

    const gVal = groveDensity(gx, gy);
    const threshold =
      reg === 'woods' ? 0.42 : reg === 'marsh' ? 0.46 : reg === 'meadow' ? 0.52 : 0.6;
    if (gVal < threshold) continue;

    // Keep discrete grove centers spaced out so groves form readable islands
    let tooClose = false;
    for (const c of groveCenters) {
      if (Math.hypot(c.x - gx, c.y - gy) < 260) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const theme = pickGroveTheme(reg);
    groveCenters.push({ x: gx, y: gy, reg, theme });

    const treeCount =
      reg === 'woods' ? rng.int(5, 8) : reg === 'marsh' ? rng.int(4, 7) : reg === 'meadow' ? rng.int(3, 5) : rng.int(2, 3);
    for (let k = 0; k < treeCount; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const dist = k === 0 ? rng.range(0, 24) : rng.range(72, 230);
      const tx = gx + Math.cos(ang) * dist;
      const ty = gy + Math.sin(ang) * dist * 0.82;
      if (!dryLand(tx, ty, 44) || onPath(tx, ty, 38) || clearingScore(tx, ty) >= 0.54) continue;

      const scale =
        reg === 'scrubland'
          ? rng.range(0.68, 0.88)
          : reg === 'woods'
            ? rng.range(0.84, 1.12)
            : rng.range(0.8, 1.06);
      const tVar = rng.pick(theme.treeTypes) + (rng.chance(0.5) ? 4 : 0);
      if (place('tree', tx, ty, scale, reg, tVar)) {
        treeAnchors.push({ x: tx, y: ty, reg, scale, theme });
      }
    }
  }

  // --- 2. Natural border treeline (60–220px perimeter belt) ----------------
  const borderSteps = 300;
  for (let i = 0; i < borderSteps; i++) {
    const side = i % 4;
    const depth = rng.range(60, 220);
    let x = 0;
    let y = 0;
    if (side === 0) {
      x = rng.range(60, WORLD_W - 60);
      y = depth;
    } else if (side === 1) {
      x = rng.range(60, WORLD_W - 60);
      y = WORLD_H - depth;
    } else if (side === 2) {
      x = depth;
      y = rng.range(60, WORLD_H - 60);
    } else {
      x = WORLD_W - depth;
      y = rng.range(60, WORLD_H - 60);
    }
    if (!onLand(x, y) || nearWater(x, y, 65) || onPath(x, y, 36)) continue;
    const reg = regionAt(x, y);
    const theme = pickGroveTheme(reg);
    if (rng.chance(0.66)) {
      const s = rng.range(0.82, 1.12);
      const tVar = rng.pick(theme.treeTypes) + (rng.chance(0.5) ? 4 : 0);
      if (place('tree', x, y, s, reg, tVar)) {
        treeAnchors.push({ x, y, reg, scale: s, theme });
      }
    } else if (dryLand(x, y, 50)) {
      const bVar = rng.pick(theme.bushTypes) + (rng.chance(0.5) ? 4 : 0);
      place('bush', x, y, rng.range(0.65, 0.92), reg, bVar);
    }
  }

  // --- 3. Bushes around tree cluster edges (only in bush-themed groves) ----
  for (const t of treeAnchors) {
    if (!t.theme.hasBushes) continue;
    if (!rng.chance(0.55)) continue;
    const ang = rng.chance(0.65) ? rng.range(0.2, Math.PI - 0.2) : rng.range(0, Math.PI * 2);
    const dist = rng.range(54, 120);
    const bx = t.x + Math.cos(ang) * dist;
    const by = t.y + Math.sin(ang) * dist * 0.78;
    if (!dryLand(bx, by, 44) || onPath(bx, by, 24)) continue;
    const bScale = t.reg === 'scrubland' ? rng.range(0.5, 0.72) : rng.range(0.58, 0.86);
    const bVar = rng.pick(t.theme.bushTypes) + (rng.chance(0.5) ? 4 : 0);
    place('bush', bx, by, bScale, t.reg, bVar);
  }

  // --- 4. Ferns & plants around tree bases/edges (only in plant-themed groves) ---
  for (const t of treeAnchors) {
    if (!t.theme.hasPlants) continue;
    if (!rng.chance(0.72)) continue;
    const count = t.reg === 'marsh' ? rng.int(1, 3) : rng.int(1, 2);
    for (let k = 0; k < count; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const dist = rng.range(36, 98);
      const px = t.x + Math.cos(ang) * dist;
      const py = t.y + Math.sin(ang) * dist * 0.75;
      if (!onLand(px, py) || onPath(px, py, 18)) continue;
      const pVar = rng.pick(t.theme.plantTypes) + (rng.chance(0.5) ? 5 : 0);
      place('plant', px, py, rng.range(0.6, 0.94), t.reg, pVar);
    }
  }

  // --- 5. Mushrooms (only in mushroom-themed groves) -----------------------
  for (const t of treeAnchors) {
    if (t.theme.hasMushrooms && rng.chance(0.58)) {
      const count = rng.int(1, 2);
      for (let k = 0; k < count; k++) {
        const ang = rng.range(0, Math.PI * 2);
        const dist = rng.range(32, 74);
        const mx = t.x + Math.cos(ang) * dist;
        const my = t.y + Math.sin(ang) * dist * 0.75;
        if (!onLand(mx, my) || onPath(mx, my, 16)) continue;
        place('mushroom', mx, my, rng.range(0.52, 0.84), t.reg);
      }
    }
  }

  // --- 6. Stones (clustered in Scrubland & rocky pockets) ------------------
  const stoneClusters = Math.round(28 * areaRatio);
  for (let c = 0; c < stoneClusters; c++) {
    const cx = rng.range(140, WORLD_W - 140);
    const cy = rng.range(140, WORLD_H - 140);
    const reg = regionAt(cx, cy);
    if (reg !== 'scrubland' && rng.chance(0.75)) continue;
    if (isClearing(cx, cy) && reg !== 'scrubland') continue;
    const count = reg === 'scrubland' ? rng.int(3, 6) : rng.int(1, 3);
    for (let k = 0; k < count; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const dist = rng.range(0, 125);
      const sx = cx + Math.cos(ang) * dist;
      const sy = cy + Math.sin(ang) * dist * 0.8;
      if (!onLand(sx, sy) || onPath(sx, sy, 28)) continue;
      place('stone', sx, sy, rng.range(0.58, reg === 'scrubland' ? 1.18 : 0.98), reg);
    }
  }

  // Scrubland hardy bushes & plants near stones
  const scrubAttempts = Math.round(90 * areaRatio);
  for (let i = 0; i < scrubAttempts; i++) {
    const x = rng.range(120, WORLD_W - 120);
    const y = rng.range(120, WORLD_H - 120);
    const reg = regionAt(x, y);
    if (reg !== 'scrubland' || isClearing(x, y) || onPath(x, y, 20)) continue;
    if (!dryLand(x, y, 40)) continue;
    if (rng.chance(0.45)) {
      place('bush', x, y, rng.range(0.48, 0.72), reg);
    } else {
      place('plant', x, y, rng.range(0.55, 0.85), reg);
    }
  }

  // --- 7. Water edge dressing (reeds, lilies, pebbles) ---------------------
  const reedAttempts = Math.round(230 * riverRatio);
  for (let i = 0; i < reedAttempts; i++) {
    const x = rng.range(60, WORLD_W - 60);
    const y = rng.range(60, WORLD_H - 60);
    if (!nearWater(x, y, 26)) continue;
    const reg = regionAt(x, y);
    if (reg === 'scrubland' && rng.chance(0.55)) continue;
    place('reed', x, y, rng.range(0.75, 1.22), reg);
  }

  const lilyAttempts = Math.round(360 * riverRatio);
  for (let i = 0; i < lilyAttempts; i++) {
    const x = rng.range(60, WORLD_W - 60);
    const y = rng.range(60, WORLD_H - 60);
    if (!inDeepWater(x, y, 24)) continue;
    place('lily', x, y, rng.range(0.7, 1.15), regionAt(x, y));
  }

  for (let i = 0; i < 140; i++) {
    const x = rng.range(3600, 4900);
    const y = rng.range(3400, 4700);
    if (!inDeepWater(x, y, 26)) continue;
    place('lily', x, y, rng.range(0.75, 1.2), 'marsh');
  }

  const pebbleAttempts = Math.round(150 * riverRatio);
  for (let i = 0; i < pebbleAttempts; i++) {
    const x = rng.range(60, WORLD_W - 60);
    const y = rng.range(60, WORLD_H - 60);
    if (!nearWater(x, y, 18)) continue;
    place('pebble', x, y, rng.range(0.7, 1.1), regionAt(x, y));
  }

  // --- 8. Wildflowers (clustered in Sunlit Oak Meadow & clearing edges) ----
  const flowerClusters = Math.round(65 * areaRatio);
  for (let c = 0; c < flowerClusters; c++) {
    const cx = rng.range(80, WORLD_W - 80);
    const cy = rng.range(80, WORLD_H - 80);
    const reg = regionAt(cx, cy);
    if (reg === 'scrubland' || (reg === 'woods' && rng.chance(0.75))) continue;
    const count = reg === 'meadow' ? rng.int(4, 8) : rng.int(2, 4);
    for (let k = 0; k < count; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const dist = rng.range(4, 85);
      const fx = cx + Math.cos(ang) * dist;
      const fy = cy + Math.sin(ang) * dist * 0.8;
      if (!onLand(fx, fy) || onPath(fx, fy, 10)) continue;
      place('flower', fx, fy, rng.range(0.7, 1.1), reg);
    }
  }

  // Occasional stumps near grove edges
  const stumpAttempts = Math.round(14 * areaRatio);
  for (let i = 0; i < stumpAttempts; i++) {
    if (treeAnchors.length === 0) break;
    const host = rng.pick(treeAnchors);
    const ang = rng.range(0, Math.PI * 2);
    const dist = rng.range(55, 110);
    const sx = host.x + Math.cos(ang) * dist;
    const sy = host.y + Math.sin(ang) * dist * 0.8;
    if (!dryLand(sx, sy, 40) || onPath(sx, sy, 22)) continue;
    place('stump', sx, sy, rng.range(0.8, 1.08), host.reg);
  }

  props.sort((a, b) => a.y - b.y);
  return { props, paths };
}

// A pleasant opening view: dry land with the stream just in frame.
export function findStart(mask: WaterMask, W: number, H: number): Vec2 {
  for (let r = 0; r < 900; r += 40) {
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const x = W / 2 + Math.cos(ang) * r;
      const y = H / 2 + Math.sin(ang) * r;
      if (x < 200 || y < 200 || x > W - 200 || y > H - 200) continue;
      if (mask.at(x, y)) continue;
      const nearWater =
        mask.at(x + 190, y) || mask.at(x - 190, y) || mask.at(x, y + 190) || mask.at(x, y - 190);
      if (nearWater) return { x, y };
    }
  }
  return { x: W / 2, y: H / 2 };
}

export function buildWorld(seed = 1337): World {
  new Rng(seed);
  const river = buildRiver();
  const mask = buildMask(river.path);
  const start = findStart(mask, WORLD_W, WORLD_H);
  const { props, paths } = scatterProps(river, mask, new Rng(seed ^ 0x9e3779b9), start);
  const solidGrid = new SpatialGrid<Prop>(256);
  for (const p of props) {
    if (SOLID_RADIUS[p.type]) {
      solidGrid.insert(p.x, p.y, p);
    }
  }
  return {
    W: WORLD_W,
    H: WORLD_H,
    river,
    mask,
    props,
    start,
    solidGrid,
    paths,
    regionAt,
    biomeWeightsAt,
  };
}

// Interpolated point across the river ribbon at a (possibly fractional) index
// `i` and across-fraction `u` (0 = left bank, 1 = right bank). Wraps around
// the open river, which is safe because both ends run off the map.
export function riverPoint(river: River, i: number, u: number): { x: number; y: number; w: number } {
  const n = river.left.length;
  let fi = i % n;
  if (fi < 0) fi += n;
  const a = Math.floor(fi);
  const b = Math.min(a + 1, n - 1);
  const k = fi - a;
  const lx = river.left[a].x + (river.left[b].x - river.left[a].x) * k;
  const ly = river.left[a].y + (river.left[b].y - river.left[a].y) * k;
  const rx = river.right[a].x + (river.right[b].x - river.right[a].x) * k;
  const ry = river.right[a].y + (river.right[b].y - river.right[a].y) * k;
  return {
    x: lx + (rx - lx) * u,
    y: ly + (ry - ly) * u,
    w: Math.hypot(rx - lx, ry - ly),
  };
}

export function nearestRiverCoords(
  river: River,
  wx: number,
  wy: number
): { i: number; u: number; x: number; y: number; dist: number } {
  const center = river.center;
  const n = center.length;
  let bestIdx = 0;
  let bestSq = Infinity;
  for (let i = 0; i < n; i++) {
    const dx = center[i].x - wx;
    const dy = center[i].y - wy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestSq) {
      bestSq = d2;
      bestIdx = i;
    }
  }
  const aIdx = Math.max(0, Math.min(n - 2, bestIdx));
  const c0 = center[aIdx];
  const c1 = center[aIdx + 1];
  const cdx = c1.x - c0.x;
  const cdy = c1.y - c0.y;
  const cLen2 = cdx * cdx + cdy * cdy || 1;
  const frac = clamp(((wx - c0.x) * cdx + (wy - c0.y) * cdy) / cLen2, 0, 1);
  let iExact = aIdx + frac;
  if (frac === 0 && bestIdx > 0) {
    const p0 = center[bestIdx - 1];
    const p1 = center[bestIdx];
    const pdx = p1.x - p0.x;
    const pdy = p1.y - p0.y;
    const pLen2 = pdx * pdx + pdy * pdy || 1;
    iExact = bestIdx - 1 + clamp(((wx - p0.x) * pdx + (wy - p0.y) * pdy) / pLen2, 0, 1);
  }
  const left = riverPoint(river, iExact, 0);
  const right = riverPoint(river, iExact, 1);
  const lrx = right.x - left.x;
  const lry = right.y - left.y;
  const lrLen2 = lrx * lrx + lry * lry || 1;
  const u = clamp(((wx - left.x) * lrx + (wy - left.y) * lry) / lrLen2, 0.14, 0.86);
  const pt = riverPoint(river, iExact, u);
  return { i: iExact, u, x: pt.x, y: pt.y, dist: Math.hypot(wx - pt.x, wy - pt.y) };
}

export interface RiverCurrent {
  tx: number;
  ty: number;
  /** World px/sec drift velocity at (i, u) */
  vx: number;
  vy: number;
  /** Dimensionless multiplier for river-index particle advection */
  indexRate: number;
}

/**
 * Evaluates the river current vector and speed multiplier at river coords (i, u).
 * Flow speeds up in narrow bends and mid-stream while slowing in wide basins and bank eddies.
 */
export function riverCurrentAt(river: River, i: number, u: number): RiverCurrent {
  const center = river.center;
  const n = center.length;
  let fi = i % n;
  if (fi < 0) fi += n;
  const idx = clamp(Math.round(fi), 0, n - 1);
  const a = center[Math.max(0, idx - 2)];
  const b = center[Math.min(n - 1, idx + 2)];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const tx = dx / len;
  const ty = dy / len;

  const p = riverPoint(river, fi, clamp(u, 0, 1));
  const widthFactor = clamp(360 / Math.max(180, p.w), 0.52, 1.45);
  const bankProfile = 0.35 + 0.65 * Math.sin(clamp(u, 0.05, 0.95) * Math.PI);
  const indexRate = widthFactor * bankProfile;
  const speed = 38 * indexRate;

  return {
    tx,
    ty,
    vx: tx * speed,
    vy: ty * speed,
    indexRate,
  };
}

// Animated shimmer, stored in river space so the render loop can advance each
// mark downstream instead of only pulsing it in place.
export function sampleSparkles(world: World, rng: Rng, count = 900): Sparkle[] {
  const out: Sparkle[] = [];
  const n = world.river.left.length;
  let guard = 0;
  while (out.length < count && guard++ < count * 40) {
    const i0 = rng.range(2, n - 3);
    const u = rng.range(0.14, 0.86);
    const p = riverPoint(world.river, i0, u);
    if (Math.min(u, 1 - u) * p.w < 12) continue;
    const r = rng.next();
    const kind: SparkleKind = r < 0.45 ? 'arc' : r < 0.72 ? 'curl' : r < 0.9 ? 'double' : 'glint';
    out.push({
      i0,
      u,
      flow: rng.range(1.4, 3.4), // river indices per second, downstream
      bob: rng.range(0.008, 0.04), // gentle across-ribbon wander
      bobSpeed: rng.range(0.3, 0.7),
      kind,
      len: rng.range(7, 20),
      r: rng.range(4, 9),
      turn: rng.range(Math.PI * 0.9, Math.PI * 1.7),
      dir: rng.chance(0.5) ? 1 : -1,
      tilt: rng.range(-0.18, 0.18),
      phase: rng.range(0, Math.PI * 2),
      speed: rng.range(0.35, 0.9),
    });
  }
  return out;
}

// Floating leaves and petals riding the current. Same river-space scheme as
// the sparkles, but slower and biased toward the shallows where debris gathers.
export function sampleFlotsam(world: World, rng: Rng, count = 64): Flotsam[] {
  const out: Flotsam[] = [];
  const n = world.river.left.length;
  const colors = [
    PAL_INT.leaf.base,
    PAL_INT.leaf.light,
    PAL_INT.leaf.dark,
    PAL_INT.bloom.pink,
    PAL_INT.bloom.white,
    PAL_INT.bloom.gold,
  ] as const;
  let guard = 0;
  while (out.length < count && guard++ < count * 40) {
    const i0 = rng.range(2, n - 3);
    const u = rng.chance(0.6)
      ? (rng.chance(0.5) ? rng.range(0.1, 0.32) : rng.range(0.68, 0.9))
      : rng.range(0.2, 0.8);
    const p = riverPoint(world.river, i0, u);
    if (Math.min(u, 1 - u) * p.w < 9) continue;
    out.push({
      i0,
      u,
      flow: rng.range(1.0, 2.6),
      bob: rng.range(0.01, 0.03),
      bobSpeed: rng.range(0.25, 0.6),
      kind: rng.chance(0.62) ? 'leaf' : 'petal',
      size: rng.range(3.5, 6.5),
      spin: rng.range(0, Math.PI * 2),
      spinSpeed: rng.range(0.15, 0.5),
      dir: rng.chance(0.5) ? 1 : -1,
      color: rng.pick(colors),
      phase: rng.range(0, Math.PI * 2),
    });
  }
  return out;
}

interface SolidFootprint {
  rx: number;
  ry: number;
  cyOffset: number;
}

const SOLID_RADIUS: Partial<Record<PropType, number>> = {
  tree: 16,
  stone: 22,
  stump: 15,
};

// Per-variant elliptical footprints anchored at prop bottom-center (mirrored variants wrap via %)
const VARIANT_COLLIDERS: Partial<Record<PropType, readonly SolidFootprint[]>> = {
  tree: [
    { rx: 24, ry: 12, cyOffset: -10 }, // tree-type1 (130x156)
    { rx: 22, ry: 11, cyOffset: -10 }, // tree-type2 (126x143)
    { rx: 26, ry: 13, cyOffset: -10 }, // tree-type3 (143x168)
    { rx: 26, ry: 13, cyOffset: -10 }, // tree-type4 (154x167)
  ],
  stone: [
    { rx: 52, ry: 18, cyOffset: -8 }, // stone1 (104x77)
    { rx: 44, ry: 16, cyOffset: -7 }, // stone2 (86x61)
    { rx: 65, ry: 22, cyOffset: -11 }, // stone3 (130x113)
  ],
};

export function isWalkable(world: World, x: number, y: number): boolean {
  const pad = 28;
  if (x < pad || y < pad || x > world.W - pad || y > world.H - pad) return false;

  // Keep feet out of the river channel
  const r = 8;
  if (
    world.mask.at(x, y) ||
    world.mask.at(x + r, y) ||
    world.mask.at(x - r, y) ||
    world.mask.at(x, y + r) ||
    world.mask.at(x, y - r)
  ) {
    return false;
  }

  const candidates = world.solidGrid ? world.solidGrid.queryRadius(x, y, 96) : world.props;
  for (const p of candidates) {
    const variants = VARIANT_COLLIDERS[p.type];
    if (variants) {
      const c = variants[p.variant % variants.length];
      const rx = c.rx * p.scale;
      const ry = c.ry * p.scale;
      const cy = p.y + c.cyOffset * p.scale;
      const nx = (x - p.x) / rx;
      const ny = (y - cy) / ry;
      if (nx * nx + ny * ny < 1) return false;
      continue;
    }
    const baseR = SOLID_RADIUS[p.type];
    if (!baseR) continue;
    const rad = baseR * p.scale;
    const dx = x - p.x;
    const dy = (y - p.y) * 1.4; // slightly elliptical footprint for 3/4 top-down
    if (dx * dx + dy * dy < rad * rad) return false;
  }
  if (world.lanterns) {
    for (const l of world.lanterns) {
      const dx = x - l.x;
      const dy = (y - l.y) * 1.4;
      if (dx * dx + dy * dy < 14 * 14) return false;
    }
  }
  return true;
}
