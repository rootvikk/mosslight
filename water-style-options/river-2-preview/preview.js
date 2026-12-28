/* Mosslight "Eastbrook" second-river preview renderer.
 * Preview-only Canvas 2D mockup; nothing in src/ imports this file.
 * Asset and style references: .agents/skills/mosslight-art-style/SKILL.md
 *
 * Eastbrook is a broad river (much wider than the in-game river's 56-132px
 * channel) with a generous lily pool. Its soft, borderless banks follow the
 * same recipe as TerrainLayer.bakeChunk in src/terrain.ts: a low-alpha olive
 * wash skirt, a pale inner shallow rim, a thin low-contrast shoreline and
 * meadow grass tufts overhanging the bank. No dark ink outline.
 */
(() => {
  'use strict';

  const TAU = Math.PI * 2;

  const GRASS = {
    base: '#c6d183',
    light: '#d8e09a',
    dark: '#adba63',
    deep: '#93a44f',
    tuft: '#7f9042',
    tuftLight: '#dfe6a2',
    inkSoft: '#5c5344',
  };

  const WATER = {
    base: '#98c6b8',
    deep: '#79ab9d',
    mid: '#8cbbae',
    light: '#d8eee6',
    glint: '#eef8f3',
    shade: '#6f9f92',
    weed: '#6f8f63',
  };

  const PROPS = {
    tree1: 'tree-type1-sprite.png',
    tree2: 'tree-type2-sprite.png',
    tree3: 'tree-type3-sprite.png',
    tree4: 'tree-type4-sprite.png',
    bush1: 'bush1-sprite.png',
    bush2: 'bush2-sprite.png',
    bush3: 'bush3-sprite.png',
    bush4: 'bush4-sprite.png',
    stone1: 'stone1-sprite.png',
    stone2: 'stone2-sprite.png',
    stone3: 'stone3-sprite.png',
    plant1: 'plant1-sprite.png',
    plant2: 'plant2-sprite.png',
    plant3: 'plant3-sprite.png',
    plant4: 'plant4-sprite.png',
    plant5: 'plant5-sprite.png',
    log1: 'log1-sprite.png',
    mushroom1: 'mushroom1-sprite.png',
  };

  /* ------------------------------------------------------------------ rng */

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeRng(seed) {
    const f = mulberry32(seed);
    return {
      next: f,
      range: (a, b) => a + (b - a) * f(),
      int: (a, b) => Math.floor(a + (b - a + 1) * f()),
      pick: (arr) => arr[Math.floor(f() * arr.length)],
      chance: (p) => f() < p,
    };
  }

  /* --------------------------------------------------------------- colors */

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ];
  }

  function rgba(hex, alpha) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  function lerp(a, b, k) {
    return a + (b - a) * k;
  }

  /* ------------------------------------------------------------- geometry */

  /**
   * Two octaves of low- and mid-frequency bank noise so the shoreline looks
   * carved out of the ground (like TerrainLayer's noise-displaced banks in the
   * game) instead of a ruled ribbon. Returns a width multiplier near 1.
   */
  function bankHash(n, salt) {
    let h = Math.imul(n ^ Math.imul(salt | 0, 374761393), 668265263) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return (((h ^ (h >>> 16)) >>> 0) / 4294967295) * 2 - 1;
  }

  function bankWobble(u, salt, seed) {
    let total = 0;
    const octaves = [
      [42, 0.055],
      [17, 0.028],
      [6.5, 0.012],
    ];
    for (const [wave, amp] of octaves) {
      const x = (u * 330) / wave + salt * 19.7 + seed * 7.3;
      const i0 = Math.floor(x);
      const k = x - i0;
      const s = k * k * (3 - 2 * k);
      const h0 = bankHash(i0, salt * 31 + seed);
      const h1 = bankHash(i0 + 1, salt * 31 + seed);
      total += amp * (h0 + (h1 - h0) * s);
    }
    return 1 + total;
  }

  /**
   * Builds the river ribbon from a smooth heading profile. The centreline is
   * integrated from a heading angle theta(u) that eases between headingKnots,
   * so bends are broad and gentle by construction — no station corners or
   * inner-bank cusps, even though Eastbrook is a wide river.
   * The banks get a little low-frequency wobble so they feel carved out of the
   * meadow rather than ruled, and a few light smoothing passes on top.
   */
  function buildRiver(spec) {
    const { L, start, headingKnots, widthAt, seed } = spec;
    const step = 4;
    const N = Math.ceil(L / step) + 1;

    const headingAt = (u) => {
      if (u <= headingKnots[0][0]) return headingKnots[0][1];
      for (let i = 0; i < headingKnots.length - 1; i++) {
        const [u0, t0] = headingKnots[i];
        const [u1, t1] = headingKnots[i + 1];
        if (u <= u1) {
          const k = (u - u0) / (u1 - u0);
          return t0 + (t1 - t0) * (k * k * (3 - 2 * k));
        }
      }
      return headingKnots[headingKnots.length - 1][1];
    };

    const centers = [];
    let px = start[0];
    let py = start[1];
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      centers.push({ x: px, y: py, w: Math.max(18, widthAt(u)) });
      const th = headingAt(Math.min(1, (i + 0.5) / (N - 1)));
      px += Math.cos(th) * step;
      py += Math.sin(th) * step;
    }

    // Extra-soft passes on the width profile so the lily pool opens out
    // gradually and the banks never step.
    const wSmooth = centers.map((c) => c.w);
    for (let pass = 0; pass < 8; pass++) {
      const src = wSmooth.slice();
      for (let i = 1; i < N - 1; i++) {
        wSmooth[i] = (src[i - 1] + src[i] * 2 + src[i + 1]) / 4;
      }
    }

    const samples = [];
    let left = [];
    let right = [];
    for (let i = 0; i < N; i++) {
      const c = centers[i];
      const prev = centers[Math.max(0, i - 1)];
      const next = centers[Math.min(N - 1, i + 1)];
      let dx = next.x - prev.x;
      let dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const nx = -dy;
      const ny = dx;
      const u = i / (N - 1);
      const wobL = bankWobble(u, 1.3, seed) * (1 + 0.035 * Math.sin(u * 21 + seed));
      const wobR = bankWobble(u, 7.9, seed + 3) * (1 + 0.035 * Math.sin(u * 19 + seed * 1.7 + 2.1));
      const halfL = Math.max(9, (wSmooth[i] / 2) * wobL);
      const halfR = Math.max(9, (wSmooth[i] / 2) * wobR);
      const l = { x: c.x + nx * halfL, y: c.y + ny * halfL };
      const r = { x: c.x - nx * halfR, y: c.y - ny * halfR };
      left.push(l);
      right.push(r);
      samples.push({
        x: c.x,
        y: c.y,
        tx: dx,
        ty: dy,
        nx,
        ny,
        w: halfL + halfR,
        halfL,
        halfR,
        u,
      });
    }

    // Three light smoothing passes on each bank in XY.
    const smooth = (pts) => {
      const out = pts.map((p) => ({ x: p.x, y: p.y }));
      for (let pass = 0; pass < 3; pass++) {
        const src = out.map((p) => ({ x: p.x, y: p.y }));
        for (let i = 1; i < src.length - 1; i++) {
          const a = src[Math.max(0, i - 1)];
          const b = src[i];
          const c2 = src[Math.min(src.length - 1, i + 1)];
          out[i].x = (a.x + b.x * 2 + c2.x) / 4;
          out[i].y = (a.y + b.y * 2 + c2.y) / 4;
        }
      }
      return out;
    };
    left = smooth(left);
    right = smooth(right);
    return { samples, left, right, spec };
  }

  function riverFrame(river, t) {
    const N = river.samples.length;
    const fi = clamp(t, 0, 1) * (N - 1);
    const a = Math.floor(fi);
    const b = Math.min(a + 1, N - 1);
    const k = fi - a;
    const s0 = river.samples[a];
    const s1 = river.samples[b];
    let tx = lerp(s0.tx, s1.tx, k);
    let ty = lerp(s0.ty, s1.ty, k);
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const l = {
      x: lerp(river.left[a].x, river.left[b].x, k),
      y: lerp(river.left[a].y, river.left[b].y, k),
    };
    const r = {
      x: lerp(river.right[a].x, river.right[b].x, k),
      y: lerp(river.right[a].y, river.right[b].y, k),
    };
    return {
      x: (l.x + r.x) * 0.5,
      y: (l.y + r.y) * 0.5,
      tx,
      ty,
      nx: -ty,
      ny: tx,
      left: l,
      right: r,
      w: Math.hypot(r.x - l.x, r.y - l.y),
    };
  }

  function pointAt(frame, u) {
    return {
      x: lerp(frame.left.x, frame.right.x, u),
      y: lerp(frame.left.y, frame.right.y, u),
    };
  }

  function localPoint(frame, lx, ly) {
    // lx along the flow tangent, ly across toward the normal
    return {
      x: frame.x + frame.tx * lx + frame.nx * ly,
      y: frame.y + frame.ty * lx + frame.ny * ly,
    };
  }

  function insetPath(river, f) {
    const p = new Path2D();
    for (let i = 0; i < river.left.length; i++) {
      const x = lerp(river.left[i].x, river.right[i].x, f);
      const y = lerp(river.left[i].y, river.right[i].y, f);
      if (i === 0) p.moveTo(x, y);
      else p.lineTo(x, y);
    }
    return p;
  }

  function ribbonPath(river) {
    const p = new Path2D();
    p.moveTo(river.left[0].x, river.left[0].y);
    for (let i = 1; i < river.left.length; i++) p.lineTo(river.left[i].x, river.left[i].y);
    for (let i = river.right.length - 1; i >= 0; i--) p.lineTo(river.right[i].x, river.right[i].y);
    p.closePath();
    return p;
  }

  function traceSmooth(ctx, pts, move = true) {
    if (pts.length < 2) return;
    if (move) ctx.moveTo(pts[0].x, pts[0].y);
    else ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  function strokeSmooth(ctx, pts, width, color, alpha) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, pts, true);
    ctx.stroke();
    ctx.restore();
  }

  /* ---------------------------------------------------------- river styles */

  function riverStyle(kind) {
    if (kind === 'isolated') {
      return {
        seed: 11,
        lineScale: 1,
        fringe: false,
        markScale: 1,
        counts: { lines: 7, cells: 5, waves: 17, curls: 7, glints: 9 },
        pools: [
          [0.07, 0.05, 0.92, '#79ab9d', 0.34],
          [0.19, -0.08, 0.86, '#74a698', 0.32],
          [0.31, 0.08, 0.8, '#8cbbae', 0.28],
          [0.43, -0.04, 0.82, '#75a799', 0.32],
          [0.54, 0.1, 0.8, '#72a395', 0.34],
          [0.63, 0.02, 0.86, '#79ab9d', 0.34],
          [0.725, 0.02, 1.04, '#6f9f92', 0.48],
          [0.775, -0.08, 0.92, '#79ab9d', 0.4],
          [0.85, 0.06, 0.86, '#74a698', 0.32],
          [0.94, -0.02, 0.8, '#78aa9c', 0.3],
        ],
        shallows: [
          [0.2, -0.33, 0.34, '#d8eee6', 0.36],
          [0.34, 0.33, 0.32, '#d8eee6', 0.34],
          [0.5, -0.32, 0.34, '#d8eee6', 0.3],
          [0.68, -0.34, 0.4, '#d8eee6', 0.32],
          [0.73, 0.34, 0.44, '#e6f4ee', 0.36],
          [0.8, -0.32, 0.4, '#d8eee6', 0.32],
          [0.9, 0.32, 0.32, '#d8eee6', 0.28],
        ],
        weeds: [
          { t: 0.3, u: 0.67, s: 0.88 },
          { t: 0.75, u: 0.36, s: 1.08 },
          { t: 0.9, u: 0.63, s: 0.72 },
        ],
      };
    }
    return {
      seed: 23,
      lineScale: 0.74,
      fringe: true,
      markScale: 1.1,
      counts: { lines: 7, cells: 5, waves: 16, curls: 6, glints: 9 },
      pools: [
        [0.07, 0.04, 0.9, '#79ab9d', 0.34],
        [0.18, -0.08, 0.84, '#74a698', 0.32],
        [0.3, 0.06, 0.78, '#8cbbae', 0.28],
        [0.42, -0.04, 0.76, '#75a799', 0.32],
        [0.54, 0.09, 0.76, '#72a395', 0.32],
        [0.64, 0.02, 0.84, '#79ab9d', 0.32],
        [0.725, 0.02, 1.04, '#6f9f92', 0.46],
        [0.78, -0.08, 0.92, '#79ab9d', 0.38],
        [0.86, 0.06, 0.86, '#74a698', 0.32],
        [0.95, -0.02, 0.8, '#78aa9c', 0.3],
      ],
      shallows: [
        [0.2, -0.33, 0.32, '#d8eee6', 0.34],
        [0.34, 0.33, 0.3, '#d8eee6', 0.32],
        [0.5, -0.31, 0.3, '#d8eee6', 0.28],
        [0.68, -0.34, 0.4, '#d8eee6', 0.3],
        [0.73, 0.34, 0.42, '#e6f4ee', 0.34],
        [0.8, -0.32, 0.38, '#d8eee6', 0.3],
        [0.9, 0.32, 0.3, '#d8eee6', 0.26],
      ],
      weeds: [
        { t: 0.29, u: 0.68, s: 0.86 },
        { t: 0.755, u: 0.36, s: 1.05 },
        { t: 0.9, u: 0.63, s: 0.7 },
      ],
    };
  }

  /* ----------------------------------------------------------- river paint */

  function drawPool(ctx, river, spec, lineScale) {
    const [t, uOff, rf, color, alpha] = spec;
    const fr = riverFrame(river, t);
    const pt = pointAt(fr, 0.5 + uOff);
    const r = fr.w * rf;
    const g = ctx.createRadialGradient(pt.x, pt.y, r * 0.06, pt.x, pt.y, r);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.55, rgba(color, alpha * 0.55));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, TAU);
    ctx.fill();
  }

  function drawWeeds(ctx, river, style) {
    const ls = style.lineScale;
    for (const w of style.weeds) {
      const fr = riverFrame(river, w.t);
      const pt = pointAt(fr, w.u);
      const rot = Math.atan2(fr.ty, fr.tx);
      const r = fr.w * 0.13 * w.s;
      ctx.save();
      ctx.translate(pt.x, pt.y);
      ctx.rotate(rot);
      ctx.filter = `blur(${1.2 * ls}px)`;
      ctx.fillStyle = rgba(WATER.weed, 0.18);
      // soft, low-detail floating patch made of only a few ovals
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 1.55, r * 0.56, 0, 0, TAU);
      ctx.ellipse(r * 0.95, -r * 0.12, r * 0.72, r * 0.34, 0, 0, TAU);
      ctx.ellipse(-r * 0.95, r * 0.1, r * 0.6, r * 0.3, 0, 0, TAU);
      ctx.fill();
      ctx.filter = `blur(${0.5 * ls}px)`;
      ctx.fillStyle = rgba('#5f7f56', 0.1);
      ctx.beginPath();
      ctx.ellipse(r * 0.2, 0, r * 1.05, r * 0.3, 0, 0, TAU);
      ctx.fill();
      ctx.filter = 'none';
      // a few short weed strands
      ctx.strokeStyle = rgba('#587553', 0.34);
      ctx.lineWidth = 1.55 * ls;
      ctx.lineCap = 'round';
      const rng = makeRng(Math.round(w.t * 1000) + style.seed);
      for (let k = 0; k < 3; k++) {
        const sx = rng.range(-r * 0.8, r * 0.8);
        const sy = rng.range(-r * 0.16, r * 0.2);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(sx + rng.range(-3, 3) * ls, sy - r * 0.28, sx + rng.range(-4, 4) * ls, sy - r * 0.5);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawEdgeRipples(ctx, river, style) {
    const ls = style.lineScale;
    const N = river.left.length;
    const rng = makeRng(style.seed * 17 + 53);
    ctx.save();
    ctx.lineCap = 'round';
    for (const f of [0.145, 0.855]) {
      for (let i = 5; i < N - 10; i += 8) {
        if (rng.chance(0.36)) continue;
        const p0x = lerp(river.left[i].x, river.right[i].x, f);
        const p0y = lerp(river.left[i].y, river.right[i].y, f);
        const p1x = lerp(river.left[i + 3].x, river.right[i + 3].x, f);
        const p1y = lerp(river.left[i + 3].y, river.right[i + 3].y, f);
        const p2x = lerp(river.left[i + 6].x, river.right[i + 6].x, f);
        const p2y = lerp(river.left[i + 6].y, river.right[i + 6].y, f);
        ctx.globalAlpha = rng.range(0.2, 0.32);
        ctx.strokeStyle = '#e8f6f0';
        ctx.lineWidth = rng.range(1.15, 1.5) * ls;
        ctx.beginPath();
        ctx.moveTo(p0x, p0y);
        ctx.quadraticCurveTo(p1x, p1y, p2x, p2y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function pickSpot(river, rng, marks, opts = {}) {
    const margin = opts.margin ?? 0.25;
    const sep = opts.sep ?? 26;
    const minBank = opts.minBank ?? 14;
    for (let tries = 0; tries < 60; tries++) {
      const t = rng.range(opts.minT ?? 0.055, opts.maxT ?? 0.95);
      const u = rng.range(margin, 1 - margin);
      const fr = riverFrame(river, t);
      const bankDist = Math.min(u, 1 - u) * fr.w;
      if (bankDist < minBank) continue;
      const pt = pointAt(fr, u);
      if (marks.some((m) => Math.hypot(m.x - pt.x, m.y - pt.y) < sep)) continue;
      marks.push({ x: pt.x, y: pt.y });
      return { fr, pt, t, u };
    }
    return null;
  }

  function drawWaveMark(ctx, rng, spot, ls) {
    const { fr, pt } = spot;
    const len = rng.range(15, 29) * ls;
    const bow = rng.range(2.5, 5.2) * ls * (rng.chance(0.2) ? -1 : 1);
    const tilt = rng.range(-0.48, 0.48);
    // across-flow axis, tilted a little toward the flow
    const ax = fr.nx * Math.cos(tilt) - fr.tx * Math.sin(tilt);
    const ay = fr.ny * Math.cos(tilt) - fr.ty * Math.sin(tilt);
    const ex0 = pt.x - ax * len * 0.5;
    const ey0 = pt.y - ay * len * 0.5;
    const ex1 = pt.x + ax * len * 0.5;
    const ey1 = pt.y + ay * len * 0.5;
    const cx = pt.x - fr.tx * 2 * bow;
    const cy = pt.y - fr.ty * 2 * bow;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#e6f5ee';
    ctx.globalAlpha = rng.range(0.34, 0.5);
    ctx.lineWidth = rng.range(1.3, 1.8) * ls;
    ctx.beginPath();
    ctx.moveTo(ex0, ey0);
    ctx.quadraticCurveTo(cx, cy, ex1, ey1);
    ctx.stroke();

    if (rng.chance(0.36)) {
      // occasional softer echo arc downstream
      const off = rng.range(4.5, 7) * ls;
      const k = 0.58;
      const ox = fr.tx * off;
      const oy = fr.ty * off;
      ctx.globalAlpha *= 0.62;
      ctx.lineWidth *= 0.84;
      ctx.beginPath();
      ctx.moveTo(pt.x - ax * len * k * 0.5 + ox, pt.y - ay * len * k * 0.5 + oy);
      ctx.quadraticCurveTo(cx + ox, cy + oy, pt.x + ax * len * k * 0.5 + ox, pt.y + ay * len * k * 0.5 + oy);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawCurlMark(ctx, rng, spot, ls) {
    const { fr, pt } = spot;
    const r = rng.range(5, 8.5) * ls;
    const dir = rng.chance(0.5) ? 1 : -1;
    const start = rng.range(0, TAU);
    const turns = rng.range(1.0, 1.35);
    const pts = [];

    // short lead-in tail, like a pen stroke curling into the spiral
    const lead = r * 1.45;
    const p0Local = localPoint(
      { ...fr, x: pt.x, y: pt.y },
      Math.cos(start) * r * 1.12 - Math.sin(start) * dir * lead * 0.55,
      Math.sin(start) * r * 1.12 + Math.cos(start) * dir * lead * 0.55
    );
    const p1Local = localPoint(
      { ...fr, x: pt.x, y: pt.y },
      Math.cos(start + dir * 0.18) * r * 1.05 - Math.sin(start + dir * 0.36) * dir * lead * 0.18,
      Math.sin(start + dir * 0.18) * r * 1.05 + Math.cos(start + dir * 0.36) * dir * lead * 0.18
    );
    pts.push(p0Local, p1Local);

    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      const ang = start + dir * TAU * turns * k;
      const rr = r * (1 - 0.72 * k);
      pts.push(localPoint({ ...fr, x: pt.x, y: pt.y }, Math.cos(ang) * rr, Math.sin(ang) * rr));
    }
    strokeSmooth(ctx, pts, rng.range(1.3, 1.75) * ls, '#ecf8f3', rng.range(0.34, 0.52));
  }

  function drawCellMark(ctx, rng, spot, ls) {
    const { fr, pt } = spot;
    const a = rng.range(22, 40) * ls;
    const b = rng.range(9, 17) * ls;
    const rot = rng.range(-0.45, 0.45);
    const start = rng.range(0, TAU);
    const sweep = rng.range(TAU * 0.5, TAU * 0.68);
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const base = { ...fr, x: pt.x, y: pt.y };
    const local = (ang, k = 1) => {
      const ex = Math.cos(ang) * a * k;
      const ey = Math.sin(ang) * b * k;
      return localPoint(base, ex * cr - ey * sr, ex * sr + ey * cr);
    };
    const pts = [];
    const steps = 11;
    for (let i = 0; i <= steps; i++) pts.push(local(start + sweep * (i / steps)));
    strokeSmooth(ctx, pts, rng.range(1.25, 1.65) * ls, '#e2f3ec', rng.range(0.26, 0.38));

    // occasionally attach a second, smaller open cell like a Wytchwood caustic chain
    if (rng.chance(0.45)) {
      const ang = start + sweep;
      const ex = Math.cos(ang) * a;
      const ey = Math.sin(ang) * b;
      const cx2 = ex * cr - ey * sr + rng.range(-4, 4) * ls;
      const cy2 = ex * sr + ey * cr + rng.range(-4, 4) * ls;
      const a2 = a * rng.range(0.42, 0.58);
      const b2 = b * rng.range(0.72, 0.95);
      const start2 = ang + rng.range(0.4, 1.3);
      const sweep2 = TAU * rng.range(0.62, 0.8);
      const pts2 = [];
      for (let i = 0; i <= 9; i++) {
        const aa = start2 + sweep2 * (i / 9);
        const lx = cx2 + Math.cos(aa) * a2;
        const ly = cy2 + Math.sin(aa) * b2;
        pts2.push(localPoint(base, lx * cr - ly * sr, lx * sr + ly * cr));
      }
      strokeSmooth(ctx, pts2, rng.range(1.15, 1.5) * ls, '#e2f3ec', rng.range(0.22, 0.32));
    }
  }

  function drawCurrentLine(ctx, rng, spot, ls) {
    const { fr, pt } = spot;
    const len = rng.range(55, 105) * ls;
    const bow = rng.range(6, 12) * ls * (rng.chance(0.5) ? 1 : -1);
    const wig = rng.range(1.3, 2.8) * ls;
    const phase = rng.range(0, TAU);
    const base = { ...fr, x: pt.x, y: pt.y };
    const pts = [];
    for (let i = 0; i <= 6; i++) {
      const k = i / 6;
      const lx = -len * 0.5 + len * k;
      const ly = bow * Math.sin(k * Math.PI) + wig * Math.sin(k * Math.PI * 2 + phase) * Math.sin(k * Math.PI);
      pts.push(localPoint(base, lx, ly));
    }
    strokeSmooth(ctx, pts, rng.range(1.4, 1.9) * ls, '#d8eee6', rng.range(0.13, 0.22));
  }

  function drawGlintMark(ctx, rng, spot, ls) {
    const { fr, pt } = spot;
    const len = rng.range(8, 14) * ls;
    const lift = rng.range(1.6, 2.8) * ls;
    const tilt = rng.range(-0.45, 0.45);
    const ax = fr.nx * Math.cos(tilt) - fr.tx * Math.sin(tilt);
    const ay = fr.ny * Math.cos(tilt) - fr.ty * Math.sin(tilt);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#f4fbf8';
    ctx.globalAlpha = rng.range(0.4, 0.58);
    ctx.lineWidth = rng.range(1.4, 1.8) * ls;
    ctx.beginPath();
    ctx.moveTo(pt.x - ax * len * 0.5, pt.y - ay * len * 0.5);
    ctx.quadraticCurveTo(pt.x - fr.tx * lift * 2, pt.y - fr.ty * lift * 2, pt.x + ax * len * 0.5, pt.y + ay * len * 0.5);
    ctx.stroke();
    if (rng.chance(0.3)) {
      ctx.globalAlpha *= 0.7;
      ctx.beginPath();
      ctx.moveTo(pt.x - ax * len * 0.26 + fr.tx * 4 * ls, pt.y - ay * len * 0.26 + fr.ty * 4 * ls);
      ctx.quadraticCurveTo(
        pt.x - fr.tx * lift * 1.4 + fr.tx * 4 * ls,
        pt.y - fr.ty * lift * 1.4 + fr.ty * 4 * ls,
        pt.x + ax * len * 0.26 + fr.tx * 4 * ls,
        pt.y + ay * len * 0.26 + fr.ty * 4 * ls
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawMarks(ctx, river, style) {
    const rng = makeRng(style.seed * 101 + 7);
    const ls = style.lineScale * style.markScale;
    const marks = [];
    const c = style.counts;

    for (let i = 0; i < c.lines; i++) {
      const spot = pickSpot(river, rng, marks, { margin: 0.23, sep: 46 });
      if (spot) drawCurrentLine(ctx, rng, spot, ls);
    }
    for (let i = 0; i < c.cells; i++) {
      const spot = pickSpot(river, rng, marks, { margin: 0.28, sep: 70, minBank: 30 });
      if (spot) drawCellMark(ctx, rng, spot, ls);
    }
    for (let i = 0; i < c.waves; i++) {
      const spot = pickSpot(river, rng, marks, { margin: 0.2, sep: 30 });
      if (spot) drawWaveMark(ctx, rng, spot, ls);
    }
    for (let i = 0; i < c.curls; i++) {
      const spot = pickSpot(river, rng, marks, { margin: 0.24, sep: 36, minBank: 22 });
      if (spot) drawCurlMark(ctx, rng, spot, ls);
    }
    for (let i = 0; i < c.glints; i++) {
      const spot = pickSpot(river, rng, marks, { margin: 0.22, sep: 25 });
      if (spot) drawGlintMark(ctx, rng, spot, ls);
    }
  }

  function drawRiver(ctx, river, style) {
    const ls = style.lineScale;
    const path = ribbonPath(river);

    // Damp-grass halo just outside the banks (in-scene only), so the river sits
    // in the meadow instead of looking pasted on top of it.
    if (style.fringe) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.filter = `blur(${6 * ls}px)`;
      ctx.strokeStyle = rgba('#93a44f', 0.3);
      ctx.lineWidth = 44 * ls;
      ctx.stroke(path);
      ctx.restore();
    }

    // Soft olive wash skirt — same recipe as TerrainLayer.bakeChunk. On the flat
    // cream isolated sheet it is feathered wider and fainter so it reads as a
    // soft halo rather than a band.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (style.fringe) {
      ctx.strokeStyle = 'rgba(88, 102, 58, 0.17)';
      ctx.lineWidth = 28 * ls;
      ctx.stroke(path);
    } else {
      ctx.filter = 'blur(5px)';
      ctx.strokeStyle = 'rgba(98, 112, 66, 0.15)';
      ctx.lineWidth = 32;
      ctx.stroke(path);
      ctx.filter = 'blur(1.5px)';
      ctx.strokeStyle = 'rgba(88, 102, 58, 0.1)';
      ctx.lineWidth = 12;
      ctx.stroke(path);
    }
    ctx.restore();

    // base wash (PAL.water.base, gently varied along the flow)
    const start = riverFrame(river, 0);
    const end = riverFrame(river, 1);
    const grad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
    grad.addColorStop(0, '#9bc8ba');
    grad.addColorStop(0.45, '#98c6b8');
    grad.addColorStop(1, '#94c2b4');
    ctx.fillStyle = grad;
    ctx.fill(path);

    // river interior, clipped to the banks
    ctx.save();
    ctx.clip(path);

    for (const p of style.pools) drawPool(ctx, river, p, ls);
    for (const s of style.shallows) drawPool(ctx, river, s, ls);

    // Pale shallow-water rim inside the banks — same recipe as bakeChunk:
    // 18px at 50% pale light, then 6px at 16% foam, clipped so only the inner
    // half of each stroke shows.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = WATER.light;
    ctx.lineWidth = 18 * ls;
    ctx.stroke(path);
    ctx.globalAlpha = 0.16;
    ctx.strokeStyle = '#e8f5ef';
    ctx.lineWidth = 6 * ls;
    ctx.stroke(path);
    ctx.restore();

    // Soft blurred shoal wash hugging each side
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.filter = `blur(${6 * ls}px)`;
    ctx.strokeStyle = rgba(WATER.light, 0.3);
    ctx.lineWidth = 20 * ls;
    ctx.stroke(insetPath(river, 0.14));
    ctx.stroke(insetPath(river, 0.86));
    ctx.restore();

    drawWeeds(ctx, river, style);
    drawEdgeRipples(ctx, river, style);
    drawMarks(ctx, river, style);

    ctx.restore();

    // Thin, low-contrast shoreline (no dark ink). Mirrors the two faint edge
    // strokes in TerrainLayer.bakeChunk so the water blends with the meadow.
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(70, 95, 78, 0.24)';
    ctx.lineWidth = 2.8 * ls;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(122, 152, 126, 0.24)';
    ctx.lineWidth = 1.1 * ls;
    ctx.stroke(path);
    ctx.restore();
  }

  /* ----------------------------------------------------------- meadow paint */

  function drawSoftBlob(ctx, x, y, rx, ry, rot, color, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(rx, ry));
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(0.55, rgba(color, alpha * 0.55));
    g.addColorStop(1, rgba(color, 0));
    ctx.scale(1, ry / rx);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function paintMeadow(ctx, W, H, seed) {
    const rng = makeRng(seed);
    ctx.fillStyle = GRASS.base;
    ctx.fillRect(0, 0, W, H);

    // large, gentle watercolour-ish patches
    const washColors = [GRASS.light, '#d2dc93', GRASS.dark, '#b8c66d', GRASS.deep, '#cbd681'];
    for (let i = 0; i < 30; i++) {
      const x = rng.range(-80, W + 80);
      const y = rng.range(-80, H + 80);
      const r = rng.range(130, 330);
      drawSoftBlob(ctx, x, y, r, r * rng.range(0.55, 0.9), rng.range(0, Math.PI), rng.pick(washColors), rng.range(0.12, 0.27));
    }
    // a sun-warmed clearing patch
    drawSoftBlob(ctx, W * 0.36, H * 0.36, 430, 300, 0.15, '#e2e8a3', 0.3);
    drawSoftBlob(ctx, W * 0.77, H * 0.72, 360, 260, -0.4, '#dfe6a2', 0.2);

    // grass tufts — small, low contrast, many of them
    const tuftColors = [GRASS.tuft, GRASS.tuft, GRASS.deep, GRASS.tuftLight, GRASS.inkSoft];
    for (let i = 0; i < 3000; i++) {
      const x = rng.range(0, W);
      const y = rng.range(0, H);
      const blades = rng.int(2, 4);
      const len = rng.range(4.2, 8.6);
      const col = rng.chance(0.78) ? rng.pick([GRASS.tuft, GRASS.tuft, GRASS.deep]) : rng.pick([GRASS.tuftLight, GRASS.inkSoft]);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = col;
      ctx.globalAlpha = rng.range(0.28, 0.58);
      ctx.lineWidth = rng.range(1.1, 1.7);
      for (let b = 0; b < blades; b++) {
        const lean = rng.range(-3.4, 3.4);
        const ll = len * rng.range(0.7, 1.1);
        ctx.beginPath();
        ctx.moveTo(x + b * 1.1 - blades * 0.5, y);
        ctx.quadraticCurveTo(x + b * 1.1 + lean * 0.4, y - ll * 0.55, x + b * 1.1 + lean, y - ll);
        ctx.stroke();
      }
      ctx.restore();
    }

    // tiny ink dots and marks
    for (let i = 0; i < 950; i++) {
      const x = rng.range(0, W);
      const y = rng.range(0, H);
      ctx.save();
      if (rng.chance(0.64)) {
        ctx.globalAlpha = rng.range(0.15, 0.34);
        ctx.fillStyle = rng.chance(0.55) ? GRASS.tuft : '#8f9c53';
        ctx.beginPath();
        ctx.ellipse(x, y, rng.range(1, 2.3), rng.range(0.7, 1.5), 0, 0, TAU);
        ctx.fill();
      } else {
        ctx.globalAlpha = rng.range(0.16, 0.3);
        ctx.strokeStyle = rng.chance(0.5) ? GRASS.tuft : GRASS.inkSoft;
        ctx.lineWidth = 1.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + rng.range(-4, 4), y + rng.range(-3, 2));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawFlower(ctx, x, y, size, color, rng) {
    const stemTop = y - size * 3.2;
    const sway = rng.range(-3, 3);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = GRASS.tuft;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + sway * 0.5, y - size * 1.7, x + sway, stemTop);
    ctx.stroke();
    const cx = x + sway;
    ctx.globalAlpha = 1;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + rng.range(-0.12, 0.12);
      ctx.beginPath();
      ctx.ellipse(cx + Math.cos(a) * size * 0.58, stemTop + Math.sin(a) * size * 0.58, size * 0.46, size * 0.34, a, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = GRASS.inkSoft;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(cx, stemTop, size * 0.28, 0, TAU);
    ctx.fillStyle = '#e9cf72';
    ctx.fill();
    ctx.restore();
  }

  function drawFlowerCluster(ctx, x, y, count, color, seed) {
    const rng = makeRng(seed);
    for (let i = 0; i < count; i++) {
      const fx = x + rng.range(-28, 28);
      const fy = y + rng.range(-12, 12);
      drawFlower(ctx, fx, fy, rng.range(2.8, 3.8), color, rng);
    }
  }

  function drawBankGrass(ctx, river, style) {
    const rng = makeRng(style.seed * 13 + 91);
    const N = river.left.length;
    // Same idea as TerrainLayer.precomputeBanks in src/terrain.ts: soft moss
    // dabs plus short grass blades leaning out over the water, scattered along
    // both banks so the shoreline is feathered by the meadow instead of ending
    // on a hard line.
    for (const side of [1, -1]) {
      const pts = side === 1 ? river.left : river.right; // +normal is left
      for (let i = 2; i < N - 3; i += 3) {
        if (!rng.chance(0.78)) continue;
        const p = pts[i];
        const s = river.samples[i];
        const ox = s.nx * side;
        const oy = s.ny * side;

        if (rng.chance(0.5)) {
          const mossRx = rng.range(6, 14);
          const mossRy = rng.range(3, 6);
          ctx.save();
          ctx.globalAlpha = 0.26;
          ctx.fillStyle = GRASS.deep;
          ctx.beginPath();
          ctx.ellipse(p.x + ox * 2.5, p.y + oy * 2.5 + 2, mossRx, mossRy, 0, 0, TAU);
          ctx.fill();
          ctx.restore();
        }

        const blades = rng.int(2, 4);
        ctx.save();
        ctx.lineCap = 'round';
        for (let b = 0; b < blades; b++) {
          // roots sit right on (or a hair outside) the shoreline
          const bx = p.x + ox * rng.range(-1, 4.5) + rng.range(-5, 5);
          const by = p.y + oy * rng.range(-1, 4.5) + rng.range(-2, 2);
          // lean gently toward the water while growing up
          const lean = -ox * rng.range(1, 6) + rng.range(-3.5, 3.5);
          const len = rng.range(7, 16);
          const tipX = bx + lean;
          const tipY = by - len;
          ctx.strokeStyle = rng.chance(0.38) ? GRASS.tuftLight : GRASS.tuft;
          ctx.globalAlpha = rng.range(0.55, 0.9);
          ctx.lineWidth = rng.range(1.4, 2.4);
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(
            bx + lean * 0.35 + rng.range(-1.5, 1.5),
            by - len * 0.55,
            tipX,
            tipY
          );
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  /* --------------------------------------------------- river-side dressing */

  function drawReeds(ctx, x, y, scale, seed) {
    const rng = makeRng(seed);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // low leafy blades first
    for (let i = 0; i < 3; i++) {
      const dir = rng.chance(0.5) ? -1 : 1;
      const bx = x + rng.range(-5, 5) * scale;
      const tipX = bx + dir * rng.range(11, 21) * scale;
      const tipY = y - rng.range(10, 22) * scale;
      const ctrlX = bx + dir * rng.range(4, 8) * scale;
      const ctrlY = y - rng.range(11, 19) * scale;
      ctx.beginPath();
      ctx.moveTo(bx, y);
      ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      ctx.quadraticCurveTo(ctrlX + dir * 1.6 * scale, ctrlY + 4 * scale, bx, y);
      ctx.closePath();
      ctx.fillStyle = rng.pick(['#7c9a41', '#728f3b', '#88a64a']);
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = '#4d652f';
      ctx.lineWidth = 1.2 * scale;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // upright stems with cattail heads
    const stems = rng.int(2, 3);
    for (let i = 0; i < stems; i++) {
      const bx = x + rng.range(-10, 10) * scale;
      const topY = y - rng.range(38, 62) * scale;
      const bend = rng.range(-7, 7) * scale;
      ctx.strokeStyle = '#5b7837';
      ctx.lineWidth = 2.6 * scale;
      ctx.beginPath();
      ctx.moveTo(bx, y);
      ctx.quadraticCurveTo(bx + bend * 0.25, (y + topY) * 0.5, bx + bend, topY);
      ctx.stroke();

      ctx.save();
      ctx.translate(bx + bend, topY + 5 * scale);
      ctx.rotate(bend * 0.018);
      ctx.fillStyle = '#8d6a4c';
      ctx.strokeStyle = '#3a2c20';
      ctx.lineWidth = 1.8 * scale;
      ctx.beginPath();
      ctx.ellipse(0, 0, 3.6 * scale, 9.6 * scale, 0, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = '#b08a66';
      ctx.beginPath();
      ctx.ellipse(-1.0 * scale, -2.3 * scale, 1.1 * scale, 5.0 * scale, 0.1, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawLily(ctx, x, y, r, rot) {
    ctx.save();
    const gap = 0.62;
    const start = rot + gap / 2;
    const end = rot + TAU - gap / 2;
    const p = new Path2D();
    p.moveTo(x, y);
    for (let i = 0; i <= 26; i++) {
      const a = start + (end - start) * (i / 26);
      const rr = r * (1 + 0.025 * Math.sin(a * 3 + rot));
      const px = x + Math.cos(a) * rr;
      const py = y + Math.sin(a) * rr * 0.62;
      if (i === 0) p.lineTo(px, py);
      else p.lineTo(px, py);
    }
    p.closePath();
    ctx.fillStyle = '#8aa94e';
    ctx.fill(p);
    // soft top-light wash
    ctx.save();
    ctx.clip(p);
    const g = ctx.createLinearGradient(x - r, y - r * 0.6, x + r, y + r * 0.6);
    g.addColorStop(0, 'rgba(196, 215, 124, 0.62)');
    g.addColorStop(0.55, 'rgba(143, 174, 82, 0.14)');
    g.addColorStop(1, 'rgba(80, 110, 56, 0.28)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r - 2, y - r - 2, r * 2 + 4, r * 2 + 4);
    ctx.restore();
    ctx.strokeStyle = 'rgba(56, 78, 40, 0.75)';
    ctx.lineWidth = 1.7;
    ctx.lineJoin = 'round';
    ctx.stroke(p);
    // single vein
    ctx.strokeStyle = 'rgba(70, 96, 43, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    const va = rot + Math.PI;
    ctx.lineTo(x + Math.cos(va) * r * 0.86, y + Math.sin(va) * r * 0.53);
    ctx.stroke();
    ctx.restore();
  }

  function drawPebble(ctx, x, y, rx, ry, rot) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
    ctx.fillStyle = '#b3ab9c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(92, 83, 68, 0.55)';
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.35;
    ctx.stroke();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = '#d2cbbd';
    ctx.beginPath();
    ctx.ellipse(-rx * 0.22, -ry * 0.25, rx * 0.42, ry * 0.3, -0.2, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function drawLilyRipple(ctx, x, y, rx, ry) {
    ctx.save();
    ctx.strokeStyle = 'rgba(233, 247, 241, 0.42)';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, Math.PI * 0.08, Math.PI * 0.92);
    ctx.stroke();
    ctx.globalAlpha = 0.42;
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.62, ry * 0.62, 0, Math.PI * 1.08, Math.PI * 1.72);
    ctx.stroke();
    ctx.restore();
  }

  /* ------------------------------------------------------------- mock scene */

  // Both rivers share the same broad S-shaped diagonal sweep, with gentle
  // heading swings (+/- ~12 deg) around the down-left flow so curvature stays
  // low enough for a wide channel to stay perfectly smooth on both banks.
  const RIVER_KNOTS = [
    [0.0, 2.0],
    [0.2, 2.4],
    [0.4, 2.04],
    [0.62, 2.4],
    [0.84, 2.08],
    [1.0, 2.36],
  ];

  const SCENE_RIVER = {
    seed: 23,
    L: 1500,
    start: [1360, -160],
    headingKnots: RIVER_KNOTS,
    // ~220-280px channel, opening to a ~430px lily pool around u = 0.68.
    widthAt: (u) =>
      250 +
      14 * Math.sin(TAU * u * 1.7 + 0.2) +
      14 * Math.sin(TAU * u * 3.1 + 1.7) +
      160 * Math.exp(-Math.pow((u - 0.68) / 0.115, 2)),
  };

  const ISOLATED_RIVER = {
    seed: 11,
    L: 1560,
    start: [1390, -170],
    headingKnots: RIVER_KNOTS,
    // ~255-318px channel, opening to a ~470px lily pool around u = 0.70.
    widthAt: (u) =>
      286 +
      16 * Math.sin(TAU * u * 1.7 + 0.5) +
      16 * Math.sin(TAU * u * 3.1 + 1.2) +
      165 * Math.exp(-Math.pow((u - 0.70) / 0.115, 2)),
  };

  function renderIsolated(canvas) {
    const ctx = canvas.getContext('2d');
    const W = 1600;
    const H = 900;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);

    ctx.fillStyle = '#faf6ea';
    ctx.fillRect(0, 0, W, H);

    const river = buildRiver(ISOLATED_RIVER);
    window.__rivers = window.__rivers || {};
    window.__rivers.isolated = river;
    const style = riverStyle('isolated');

    // No ground shadow, border or scattered flecks on the isolated sheet: the
    // background stays a completely flat warm cream per the art-style rules.
    drawRiver(ctx, river, style);
  }

  function drawSprite(ctx, img, x, y, scale, flip = false) {
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    ctx.save();
    if (flip) {
      ctx.translate(x, y);
      ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, -h, w, h);
    } else {
      ctx.drawImage(img, x - w / 2, y - h, w, h);
    }
    ctx.restore();
  }

  function applyPaperFinish(ctx, W, H) {
    // faint warm sunlight + vignette
    let g = ctx.createRadialGradient(W * 0.34, H * 0.34, W * 0.08, W * 0.45, H * 0.45, W * 0.78);
    g.addColorStop(0, 'rgba(255, 249, 220, 0.1)');
    g.addColorStop(0.5, 'rgba(255, 249, 220, 0.02)');
    g.addColorStop(1, 'rgba(52, 64, 32, 0.14)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // fine paper grain, generated once at half resolution
    const gw = 800;
    const gh = 500;
    const nc = document.createElement('canvas');
    nc.width = gw;
    nc.height = gh;
    const nctx = nc.getContext('2d');
    const im = nctx.createImageData(gw, gh);
    const rng = makeRng(8675309);
    for (let i = 0; i < gw * gh; i++) {
      const v = rng.range(0, 1);
      const warm = rng.range(-8, 8);
      im.data[i * 4] = 255 + warm;
      im.data[i * 4 + 1] = 255;
      im.data[i * 4 + 2] = 240 - warm;
      im.data[i * 4 + 3] = v < 0.5 ? rng.range(0, 20) : rng.range(0, 12);
    }
    nctx.putImageData(im, 0, 0);
    ctx.save();
    ctx.globalAlpha = 0.34;
    ctx.globalCompositeOperation = 'soft-light';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(nc, 0, 0, W, H);
    ctx.restore();
  }

  async function renderMockup(canvas) {
    const ctx = canvas.getContext('2d');
    const W = 1600;
    const H = 1000;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);

    const river = buildRiver(SCENE_RIVER);
    window.__rivers.scene = river;
    const style = riverStyle('scene');

    paintMeadow(ctx, W, H, 9001);

    // a few wildflower patches in the meadow
    drawFlowerCluster(ctx, 420, 352, 4, '#f6f1e2', 501);
    drawFlowerCluster(ctx, 560, 470, 3, '#efc0ca', 502);
    drawFlowerCluster(ctx, 428, 758, 3, '#f6f1e2', 507);
    drawFlowerCluster(ctx, 1212, 400, 4, '#f6f1e2', 503);
    drawFlowerCluster(ctx, 1330, 600, 3, '#efc0ca', 504);
    drawFlowerCluster(ctx, 900, 880, 3, '#f6f1e2', 505);
    drawFlowerCluster(ctx, 232, 560, 3, '#f6f1e2', 506);
    drawFlowerCluster(ctx, 335, 398, 3, '#f6f1e2', 508);

    // River: soft damp-grass halo + olive skirt + borderless shoreline, then
    // the meadow's own grass tufts feathering the bank edge.
    drawRiver(ctx, river, style);
    drawBankGrass(ctx, river, style);

    // small pebbles resting on the bank edge
    const pebSpec = [
      [0.41, -0.012, 2, 5, 9, 6, -0.2],
      [0.585, 1.012, 4, 4, 8, 5.5, 0.3],
      [0.585, 1.012, 16, 10, 5.5, 4, -0.1],
      [0.865, -0.01, 2, 6, 7, 5, 0.1],
    ];
    for (const [t, u, dx, dy, rx, ry, rot] of pebSpec) {
      const fr = riverFrame(river, t);
      const p = pointAt(fr, u);
      drawPebble(ctx, p.x + dx, p.y + dy, rx, ry, rot);
    }

    const items = [];
    const addSprite = (name, x, y, scale, flip = false) => {
      items.push({
        y,
        draw: (c) => drawSprite(c, IMAGES[name], x, y, scale, flip),
      });
    };

    /* --- left / west bank -------------------------------------------------- */
    addSprite('tree3', 176, 330, 1.04, false);
    addSprite('bush1', 418, 282, 0.8, false);
    addSprite('plant2', 576, 356, 0.86, false);
    addSprite('bush2', 700, 242, 0.88, true);
    addSprite('plant3', 392, 480, 0.86, true);
    addSprite('stone1', 512, 528, 0.84, false);
    addSprite('plant1', 488, 694, 0.82, false);
    addSprite('log1', 362, 646, 0.95, false);
    addSprite('mushroom1', 268, 628, 0.82, false);
    addSprite('stone2', 322, 512, 0.8, false);
    addSprite('plant4', 332, 792, 0.78, true);
    addSprite('bush3', 150, 880, 0.8, false);
    addSprite('plant5', 246, 946, 0.82, false);

    /* --- right / east bank ------------------------------------------------ */
    addSprite('tree4', 1460, 322, 0.97, false);
    addSprite('bush4', 1388, 462, 0.82, true);
    addSprite('stone3', 1118, 552, 0.8, true);
    addSprite('bush2', 1266, 688, 0.94, false);
    addSprite('mushroom1', 1212, 612, 0.76, true);
    addSprite('plant2', 1090, 616, 0.7, true);
    addSprite('tree1', 1474, 902, 1.0, true);
    addSprite('plant5', 955, 780, 0.86, true);
    addSprite('bush1', 808, 972, 0.72, true);
    addSprite('plant4', 1162, 872, 0.86, false);
    addSprite('plant1', 1310, 792, 0.78, false);
    addSprite('stone2', 1008, 958, 0.72, false);

    /* --- water-side dressing (drawn in the same depth order) --------------- */
    const addReeds = (t, u, scale, seed) => {
      const fr = riverFrame(river, t);
      const p = pointAt(fr, u);
      items.push({ y: p.y, draw: (c) => drawReeds(c, p.x, p.y, scale, seed) });
    };
    addReeds(0.225, 0.025, 1.06, 81);
    addReeds(0.3, 0.04, 1.02, 82);
    addReeds(0.32, 0.965, 0.95, 86);
    addReeds(0.565, 0.972, 1.02, 83);
    addReeds(0.56, 0.035, 1.0, 85);
    addReeds(0.66, 0.035, 1.06, 84);
    addReeds(0.82, 0.015, 0.92, 87);

    const addLily = (t, u, r, rot, ripple = true) => {
      const fr = riverFrame(river, t);
      const p = pointAt(fr, u);
      if (ripple) items.push({ y: p.y - 1, draw: (c) => drawLilyRipple(c, p.x, p.y, r * 1.65, r * 1.0) });
      items.push({ y: p.y, draw: (c) => drawLily(c, p.x, p.y, r, rot) });
    };
    addLily(0.695, 0.4, 20, 0.7, true);
    addLily(0.72, 0.56, 24, 2.6, true);
    addLily(0.745, 0.36, 18, 4.1, false);
    addLily(0.765, 0.62, 20, 1.8, true);
    addLily(0.79, 0.45, 16, 5.2, false);
    addLily(0.708, 0.65, 15, 3.3, false);
    addLily(0.712, 0.72, 19, 0.3, true);

    items.sort((a, b) => a.y - b.y);
    for (const item of items) item.draw(ctx);

    applyPaperFinish(ctx, W, H);
  }

  /* --------------------------------------------------------------- exports */

  let resolveImages;
  const IMAGES = {};
  const imagesReady = new Promise((res) => {
    resolveImages = res;
  });

  function loadImages() {
    const entries = Object.entries(PROPS);
    let leftToLoad = entries.length;
    for (const [key, file] of entries) {
      const img = new Image();
      img.onload = () => {
        IMAGES[key] = img;
        leftToLoad -= 1;
        if (leftToLoad === 0) resolveImages();
      };
      img.onerror = () => {
        console.error('Failed to load sprite', file);
        leftToLoad -= 1;
        if (leftToLoad === 0) resolveImages();
      };
      img.src = `../../assets/${file}`;
    }
  }

  async function main() {
    loadImages();
    await imagesReady;
    const isolated = document.getElementById('isolated');
    const mockup = document.getElementById('mockup');
    renderIsolated(isolated);
    await renderMockup(mockup);
    window.__preview = {
      isolated: () => isolated.toDataURL('image/png'),
      mockup: () => mockup.toDataURL('image/png'),
    };
    window.__previewReady = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', main);
  } else {
    main();
  }
})();
