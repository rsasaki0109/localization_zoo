// Models for the 3D simulator (lidar3d.html): buildings with roofs, cars, trees and street furniture.
// Every model adds (a) simple shapes to world.objs, which the LiDAR and the camera occlusion test are ray-cast against,
// and (b) a function in world.models that draws the detailed mesh. Shapes marked `hide` are covered by a mesh.
// Uses the vector helpers of lidar3d.html.
'use strict';

// ================================================================ mesh builder
// Vertex: position (3 float), normal (3 int8) + seed (int8), colour (3 uint8) + kind (uint8), uv (2 float) = 28 bytes.
const KIND = { plain: 0, facade: 1, asphalt: 2, leaf: 3, tiles: 4, glass: 5, light: 6, paving: 7, grass: 8, plaster: 9 };
class Geo {
  constructor(cap = 1 << 15) { this.n = 0; this.k = 0; this.seed = 0; this.M = null; this.grow(cap); }
  grow(cap) {
    const b = new ArrayBuffer(cap * 28), old = this.u8;
    this.f32 = new Float32Array(b); this.i8 = new Int8Array(b); this.u8 = new Uint8Array(b); this.cap = cap;
    if (old) this.u8.set(old.subarray(0, this.n * 28));
  }
  data() { return this.u8.subarray(0, this.n * 28); }
  at(x, y, z, yaw, s = 1) { this.M = x === undefined ? null : { x, y, z, c: Math.cos(yaw) * s, s: Math.sin(yaw) * s, k: s }; return this; }
  vert(p, n, col, u, v) {
    if (this.n === this.cap) this.grow(this.cap * 2);
    const i = this.n++, f = i * 7, b = i * 28, M = this.M;
    let [x, y, z] = p, [a, e, g] = n;
    if (M) {
      [x, y, z] = [M.x + M.c * x - M.s * y, M.y + M.s * x + M.c * y, M.z + M.k * z];
      [a, e, g] = [(M.c * a - M.s * e) / M.k, (M.s * a + M.c * e) / M.k, g];
    }
    this.f32[f] = x; this.f32[f + 1] = y; this.f32[f + 2] = z; this.f32[f + 5] = u; this.f32[f + 6] = v;
    this.i8[b + 12] = Math.round(a * 127); this.i8[b + 13] = Math.round(e * 127); this.i8[b + 14] = Math.round(g * 127); this.i8[b + 15] = Math.round(this.seed * 127);
    for (let q = 0; q < 3; q++) this.u8[b + 16 + q] = Math.max(0, Math.min(255, Math.round(col[q] * 255)));
    this.u8[b + 19] = this.k;
  }
  tri(a, b, c, col, n, ua, ub, uc) {
    if (!n) { n = cross(sub(b, a), sub(c, a)); const l = norm(n); if (l < 1e-9) return; n = mul(n, 1 / l); }
    const s = Array.isArray(n[0]);
    this.vert(a, s ? n[0] : n, col, ...(ua || [0, 0])); this.vert(b, s ? n[1] : n, col, ...(ub || [0, 0])); this.vert(c, s ? n[2] : n, col, ...(uc || [0, 0]));
  }
  // uv = [u0, v0, u1, v1] over a→b, a→d.
  quad(a, b, c, d, col, uv, n) {
    const [u0, v0, u1, v1] = uv || [0, 0, 1, 1];
    const s = n && Array.isArray(n[0]);
    this.tri(a, b, c, col, s ? [n[0], n[1], n[2]] : n, [u0, v0], [u1, v0], [u1, v1]);
    this.tri(a, c, d, col, s ? [n[0], n[2], n[3]] : n, [u0, v0], [u1, v1], [u0, v1]);
  }
  box(cx, cy, z0, sx, sy, sz, col, top) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z1 = z0 + sz;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], top || col, [0, 0, sx, sy]);
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0], col, [0, 0, sx, sy]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col, [0, 0, sx, sz]);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], col, [0, 0, sy, sz]);
    this.quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], col, [0, 0, sx, sz]);
    this.quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], col, [0, 0, sy, sz]);
  }
  // Cone frustum between two points, with smooth normals.
  tube(a, b, r0, r1, col, N = 8, caps = true) {
    let w = sub(b, a); const L = norm(w); w = mul(w, 1 / L);
    let e = cross(w, Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]); e = mul(e, 1 / norm(e));
    const f = cross(w, e), sl = (r0 - r1) / L, q = 1 / Math.hypot(1, sl);
    const dir = (i) => { const t = 2 * Math.PI * i / N; return add(mul(e, Math.cos(t)), mul(f, Math.sin(t))); };
    for (let i = 0; i < N; i++) {
      const d0 = dir(i), d1 = dir(i + 1), n0 = mul(add(d0, mul(w, sl)), q), n1 = mul(add(d1, mul(w, sl)), q);
      const p = (d, c, r) => add(c, mul(d, r));
      this.quad(p(d0, a, r0), p(d1, a, r0), p(d1, b, r1), p(d0, b, r1), col, [i / N, 0, (i + 1) / N, L], [n0, n1, n1, n0]);
      if (caps) { if (r1 > 0) this.tri(b, p(d0, b, r1), p(d1, b, r1), col, w); if (r0 > 0) this.tri(a, p(d1, a, r0), p(d0, a, r0), col, mul(w, -1)); }
    }
  }
  cyl(x, y, r0, r1, z0, z1, col, N = 10) { this.tube([x, y, z0], [x, y, z1], r0, r1, col, N); }
  // Sphere with a lumpy surface; lump is the largest relative displacement.
  blob(x, y, z, r, col, rng, lump, NA = 10, NE = 6) {
    const g = [], ph = [rng.u() * 6.3, rng.u() * 6.3, rng.u() * 6.3];
    for (let j = 0; j <= NE; j++) for (let i = 0; i <= NA; i++) {
      const a = 2 * Math.PI * (i % NA) / NA, e = -Math.PI / 2 + Math.PI * j / NE;
      const d = [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
      const s = 1 + lump * (Math.sin(3.1 * d[0] + ph[0]) + Math.sin(3.7 * d[1] + ph[1]) + Math.sin(4.3 * d[2] + ph[2])) / 3;
      g.push([[x + r * s * d[0], y + r * s * d[1], z + r * s * d[2]], d, [i / NA * 6 * r, j / NE * 3 * r]]);
    }
    const W = NA + 1;
    for (let j = 0; j < NE; j++) for (let i = 0; i < NA; i++) {
      const A = g[j * W + i], B = g[j * W + i + 1], C = g[(j + 1) * W + i + 1], D = g[(j + 1) * W + i];
      if (j > 0) this.tri(A[0], B[0], C[0], col, [A[1], B[1], C[1]], A[2], B[2], C[2]);
      if (j < NE - 1) this.tri(A[0], C[0], D[0], col, [A[1], C[1], D[1]], A[2], C[2], D[2]);
    }
  }
  // A flat strip of half width w along a→b, laid dz above the terrain. ext lengthens both ends.
  strip(T, a, b, w, dz, col, ext = 0, step = 0) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-3) return;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, n = step ? Math.ceil((L + 2 * ext) / step) : 1, m = step ? Math.ceil(2 * w / step) : 1;
    const P = (i, j) => { const s = -ext + (L + 2 * ext) * i / n, q = w - 2 * w * j / m, x = a[0] + ux * s - uy * q, y = a[1] + uy * s + ux * q; return [x, y, T.h(x, y) + dz]; };
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) this.quad(P(i, j + 1), P(i + 1, j + 1), P(i + 1, j), P(i, j), col);
  }
}

// ================================================================ ray tests for the extra shapes
function hitTri(q, o, d, best) {
  const { a, e1, e2 } = q, p = cross(d, e2), det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return best;
  const s = sub(o, a), u = dot(s, p) / det;
  if (u < 0 || u > 1) return best;
  const r = cross(s, e1), v = dot(d, r) / det;
  if (v < 0 || u + v > 1) return best;
  const t = dot(e2, r) / det;
  return t > 1e-6 && t < best ? t : best;
}
// Upright cone: base radius r at z0, apex at z1.
function hitCone(c, o, d, best) {
  const ox = o[0] - c.cx, oy = o[1] - c.cy, k2 = (c.r / (c.z1 - c.z0)) ** 2, W = c.z1 - o[2];
  const A = d[0] * d[0] + d[1] * d[1] - k2 * d[2] * d[2], B = ox * d[0] + oy * d[1] + k2 * W * d[2], C = ox * ox + oy * oy - k2 * W * W;
  const disc = B * B - A * C;
  if (disc >= 0 && Math.abs(A) > 1e-12) {
    const s = Math.sqrt(disc);
    for (const t of [(-B - s) / A, (-B + s) / A]) if (t > 1e-6 && t < best) { const z = o[2] + d[2] * t; if (z >= c.z0 && z <= c.z1) best = t; }
  }
  if (d[2] > 1e-9) {
    const t = (c.z0 - o[2]) / d[2];
    if (t > 1e-6 && t < best && (ox + d[0] * t) ** 2 + (oy + d[1] * t) ** 2 <= c.r * c.r) best = t;
  }
  return best;
}
function mkTri(a, b, c) {
  const cx = (a[0] + b[0] + c[0]) / 3, cy = (a[1] + b[1] + c[1]) / 3;
  return { type: 'tri', a, e1: sub(b, a), e2: sub(c, a), cx, cy, br: Math.max(...[a, b, c].map((p) => Math.hypot(p[0] - cx, p[1] - cy))), hide: true };
}
const hidden = (o) => Object.assign(o, { hide: true });

// ================================================================ buildings
const PLASTER = [[0.88, 0.80, 0.66], [0.84, 0.72, 0.58], [0.90, 0.86, 0.78], [0.78, 0.76, 0.72], [0.87, 0.77, 0.52], [0.80, 0.62, 0.52],
  [0.74, 0.79, 0.76], [0.76, 0.55, 0.45], [0.83, 0.82, 0.80], [0.70, 0.74, 0.80]];
const ROOFS = [[0.62, 0.30, 0.22], [0.55, 0.27, 0.21], [0.66, 0.36, 0.26], [0.34, 0.35, 0.38], [0.45, 0.30, 0.26]];
const AWN = [[0.70, 0.16, 0.16], [0.16, 0.36, 0.28], [0.18, 0.28, 0.48], [0.78, 0.60, 0.24], [0.45, 0.18, 0.26]];
// Moves edge i of the counter-clockwise polygon p inwards by off[i]. Returns null when an edge would flip or edges would cross.
function insetPoly(p, off) {
  const n = p.length, q = [], E = p.map((a, i) => { const b = p[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; });
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n, u = E[j], v = E[i], det = u[0] * v[1] - u[1] * v[0], a = p[i];
    if (Math.abs(det) < 0.06) {
      if (Math.abs(off[i] - off[j]) > 1e-9) return null;
      q.push([a[0] - v[1] * off[i], a[1] + v[0] * off[i]]);
      continue;
    }
    // a + s·u + off_j·n_u lies on the line of edge i moved by off_i.
    const s = (off[j] * (u[0] * v[0] + u[1] * v[1]) - off[i]) / det;
    q.push([a[0] - u[1] * off[j] + s * u[0], a[1] + u[0] * off[j] + s * u[1]]);
  }
  for (let i = 0; i < n; i++) { const a = q[i], b = q[(i + 1) % n]; if ((b[0] - a[0]) * E[i][0] + (b[1] - a[1]) * E[i][1] < 0) return null; }
  const o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = q[i], b = q[(i + 1) % n], c = q[j], d = q[(j + 1) % n];
    if (o(a, b, c) * o(a, b, d) < -1e-9 && o(c, d, a) * o(c, d, b) < -1e-9) return null;
  }
  return q;
}
// p: counter-clockwise footprint; base: ground level; h: eaves height above it; low: how far the walls reach below the ground.
// o.shared[i]: edge i is a party wall; o.near: worth the details; o.free(x, y): the spot is not inside another building.
function addBuilding(w, p, base, h, rng, o = {}) {
  const n = p.length, ns = Math.max(1, Math.round(h / 3.2)), sh = h / ns, shared = o.shared || p.map(() => false), near = o.near !== false;
  const seed = Math.floor(rng.u() * 127) / 127, wallC = PLASTER[Math.floor(rng.u() * PLASTER.length)].map((c) => c * (0.92 + 0.1 * rng.u()));
  const roofC = ROOFS[Math.floor(rng.u() * ROOFS.length)], shop = seed > 0.7 && ns > 1, area = area2(p) / 2, z1 = base + h, low = o.low || 0.5;
  // Roof: the free edges slope inwards at one angle, party walls stay upright and become gables.
  let top = null, hr = 0;
  const off = shared.map((s) => (s ? 0 : 1)), unit = p.map((a, i) => { const b = p[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; });
  for (let k = 0; k < 2 * n; k++) { const i = k % n, j = (i + 1) % n; if (Math.abs(unit[i][0] * unit[j][1] - unit[i][1] * unit[j][0]) < 0.06) off[i] = off[j] = Math.max(off[i], off[j]); }
  if (area < 1400 && h < 17 && h > 3 && rng.u() < 0.93) {
    let lo = 0, hi = 6.5;
    if (insetPoly(p, off.map((s) => s * hi))) lo = hi;
    for (let k = 0; k < 9 && lo < hi; k++) { const m = (lo + hi) / 2; if (insetPoly(p, off.map((s) => s * m))) lo = m; else hi = m; }
    let q = lo > 0.8 ? insetPoly(p, off.map((s) => s * lo)) : null, tan = 0.85;
    if (q && area2(q) / 2 > 0.35 * area) { lo = Math.min(lo, 2.2); tan = 1.5; q = insetPoly(p, off.map((s) => s * lo)); } // mansard with a flat top
    if (q) { top = q; hr = Math.min(5.5, lo * tan); }
  }
  const par = top ? 0 : 0.5;
  for (let i = 0; i < n; i++) {
    const a = p[i], c = p[(i + 1) % n], ex = c[0] - a[0], ey = c[1] - a[1], L = Math.hypot(ex, ey);
    w.objs.push({ type: 'wall', ax: a[0], ay: a[1], ex, ey, z0: base - low, z1: z1 + par, cx: a[0] + ex / 2, cy: a[1] + ey / 2, br: L / 2,
      bays: shared[i] || L < 2 ? 0 : Math.max(1, Math.round(L / 3.4)), ns, sh, base });
    if (top && o.roofHit !== false) {
      const q = [...top[i], z1 + hr], r = [...top[(i + 1) % n], z1 + hr], A = [...a, z1], C = [...c, z1];
      w.objs.push(mkTri(A, C, r), mkTri(A, r, q));
    }
  }
  // Balconies and awnings, only where they can be seen from the drive.
  const extras = [];
  if (near) for (let i = 0; i < n; i++) {
    const a = p[i], c = p[(i + 1) % n], L = Math.hypot(c[0] - a[0], c[1] - a[1]), nb = Math.max(1, Math.round(L / 3.4));
    if (shared[i] || L < 7) continue;
    const [ux, uy] = unit[i], nx = uy, ny = -ux, bw = L / nb;
    const spot = (s, d) => [a[0] + ux * s + nx * d, a[1] + uy * s + ny * d];
    if (o.free && ![0.2, 0.5, 0.8].every((f) => o.free(...spot(L * f, 2.5)))) continue;
    const yaw = Math.atan2(uy, ux);
    if (ns >= 3 && rng.u() < 0.45) {
      const m0 = Math.floor(rng.u() * Math.min(3, nb)), stepB = 2 + Math.floor(rng.u() * 2), solid = rng.u() < 0.5;
      for (let m = m0; m < nb; m += stepB) for (let q = 1; q < Math.min(ns, 6); q++) {
        const [x, y] = spot((m + 0.5) * bw, 0.55), z = base + q * sh - 0.1;
        extras.push({ t: 'balcony', x, y, z, yaw, wd: Math.min(2.8, bw * 0.85), solid });
        w.objs.push(hidden(mkBox(x, y, z, Math.min(2.8, bw * 0.85), 1.1, 1.2, yaw, wallC)));
      }
    }
    if (shop && rng.u() < 0.6) {
      const col = AWN[Math.floor(rng.u() * AWN.length)];
      for (let m = 0; m < nb; m++) {
        if (rng.u() < 0.3) continue;
        const s0 = (m + 0.08) * bw, s1 = (m + 0.92) * bw, zt = base + 0.95 * sh, zb = base + 0.8 * sh;
        const A = [...spot(s0, 0.05), zt], B = [...spot(s1, 0.05), zt], C = [...spot(s1, 1.3), zb], D = [...spot(s0, 1.3), zb];
        extras.push({ t: 'awning', q: [D, C, B, A], col });
        w.objs.push(mkTri(A, B, C), mkTri(A, C, D));
      }
    }
  }
  const ds = rng.u() * 1e9;
  w.models.push((g) => {
    const r2 = makeRng(ds), trim = wallC.map((c) => Math.min(1, c * 1.12 + 0.03)), stone = wallC.map((c) => c * 0.62);
    g.seed = seed;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = p[i], c = p[j], L = Math.hypot(c[0] - a[0], c[1] - a[1]), nb = shared[i] || L < 2 ? 0 : Math.max(1, Math.round(L / 3.4));
      const [ux, uy] = unit[i], nx = uy, ny = -ux;
      g.k = KIND.plaster;
      g.quad([...a, base - low], [...c, base - low], [...c, base], [...a, base], stone, [0, 0, L, low]);
      g.k = nb ? KIND.facade : KIND.plaster;
      g.quad([...a, base], [...c, base], [...c, z1], [...a, z1], wallC, nb ? [0, 0, nb, ns] : [0, 0, L, h]);
      if (top) {
        g.k = shared[i] && !off[i] ? KIND.plaster : KIND.tiles;
        const A = [...a, z1], C = [...c, z1], q = [...top[i], z1 + hr], r = [...top[j], z1 + hr], sl = Math.hypot(hr, Math.hypot(top[i][0] - a[0], top[i][1] - a[1]));
        g.quad(A, C, r, q, g.k === KIND.tiles ? roofC : wallC, [0, 0, L, sl]);
      } else {
        g.k = KIND.plaster;
        g.quad([...a, z1], [...c, z1], [...c, z1 + par], [...a, z1 + par], trim, [0, 0, L, par]);
        g.quad([...c, z1], [...a, z1], [...a, z1 + par], [...c, z1 + par], stone, [0, 0, L, par]);
      }
      if (near && !shared[i] && L > 1) {
        // Eaves and a string course above the ground floor.
        g.k = KIND.plain;
        const band = (zb, zt, d, col) => {
          const P = (e, k, z) => [e[0] + nx * k, e[1] + ny * k, z];
          g.quad(P(a, d, zb), P(c, d, zb), P(c, d, zt), P(a, d, zt), col); g.quad(P(a, d, zt), P(c, d, zt), P(c, 0, zt), P(a, 0, zt), col);
          g.quad(P(a, 0, zb), P(c, 0, zb), P(c, d, zb), P(a, d, zb), col);
        };
        band(z1 - 0.22, z1 + 0.04, 0.35, trim);
        if (ns > 1 && seed > 0.35) band(base + sh - 0.12, base + sh + 0.06, 0.1, trim);
        if (L > 5) { const s = 0.35; g.tube([a[0] + ux * s + nx * 0.1, a[1] + uy * s + ny * 0.1, base], [a[0] + ux * s + nx * 0.1, a[1] + uy * s + ny * 0.1, z1 - 0.2], 0.05, 0.05, [0.45, 0.46, 0.46], 5, false); }
      }
      // Dormers or skylights on the long slopes.
      if (near && top && off[i] && !shared[i] && L > 6 && hr > 2) {
        const mx = top[i][0] - a[0], my = top[i][1] - a[1], run = -(mx * nx + my * ny), yaw = Math.atan2(uy, ux), dorm = r2.u() < 0.55, step = 3.4 * (1 + Math.floor(r2.u() * 2));
        const s0 = (mx * ux + my * uy), s1 = L + (top[j][0] - c[0]) * ux + (top[j][1] - c[1]) * uy;
        for (let s = Math.max(2, s0 * 0.5 + 1.4); s < Math.min(L - 2, (s1 + L) / 2 - 1.4); s += step) {
          const f = 0.3, x = a[0] + ux * s - nx * run * f, y = a[1] + uy * s - ny * run * f, z = z1 + hr * f;
          if (dorm) {
            g.k = KIND.plaster; g.at(x, y, z, yaw); g.box(0, 0.75, 0.0, 1.5, 1.7, 1.25, trim, roofC);
            g.k = KIND.glass; g.quad([-0.5, -0.12, 0.25], [0.5, -0.12, 0.25], [0.5, -0.12, 1.1], [-0.5, -0.12, 1.1], [0.2, 0.25, 0.3]);
            g.k = KIND.tiles; g.quad([-0.9, -0.3, 1.25], [0, -0.3, 1.75], [0, 1.9, 1.75], [-0.9, 1.9, 1.25], roofC); g.quad([0, -0.3, 1.75], [0.9, -0.3, 1.25], [0.9, 1.9, 1.25], [0, 1.9, 1.75], roofC);
            g.k = KIND.plaster; g.tri([-0.75, -0.1, 1.25], [0.75, -0.1, 1.25], [0, -0.1, 1.7], trim); g.at();
          } else {
            const T = (e, k) => [a[0] + ux * (s + e) - nx * run * k + nx * 0.05, a[1] + uy * (s + e) - ny * run * k + ny * 0.05, z1 + hr * k + 0.07];
            g.k = KIND.glass; g.quad(T(-0.45, 0.35), T(0.45, 0.35), T(0.45, 0.58), T(-0.45, 0.58), [0.25, 0.3, 0.36]);
          }
        }
      }
    }
    if (top) { g.k = KIND.plain; for (const [i, j, k] of earClip(top)) g.tri([...top[i], z1 + hr], [...top[j], z1 + hr], [...top[k], z1 + hr], roofC.map((c) => c * 0.85), [0, 0, 1]); }
    else { g.k = KIND.asphalt; for (const [i, j, k] of earClip(p)) g.tri([...p[i], z1], [...p[j], z1], [...p[k], z1], [0.50, 0.50, 0.49], [0, 0, 1]); }
    // Chimneys near the ridge, or plant on a flat roof.
    if (near) {
      const src = top || p;
      let cx = 0, cy = 0; for (const q of src) { cx += q[0] / n; cy += q[1] / n; }
      const yaw = Math.atan2(unit[0][1], unit[0][0]);
      for (let k = 0, m = 1 + Math.floor(r2.u() * 2.5); k < m; k++) {
        const v = src[Math.floor(r2.u() * n)], f = 0.25 + 0.5 * r2.u(), x = v[0] * f + cx * (1 - f), y = v[1] * f + cy * (1 - f);
        if (!inPoly(x, y, p)) continue;
        g.k = KIND.plain; g.at(x, y, z1 + (top ? hr - 0.5 : 0), yaw);
        if (top) { g.box(0, 0, 0, 0.9, 0.55, 1.7, [0.52, 0.34, 0.28]); g.box(0, 0, 1.7, 1.05, 0.7, 0.12, [0.6, 0.58, 0.55]); for (const e of [-0.22, 0.22]) g.cyl(e, 0, 0.1, 0.09, 1.8, 2.1, [0.55, 0.3, 0.22], 6); }
        else { g.box(0, 0, 0, 2.4, 1.6, 1.3, [0.68, 0.70, 0.72]); g.cyl(0.4, 0, 0.45, 0.45, 1.3, 1.4, [0.25, 0.26, 0.28], 10); }
        g.at();
      }
    }
    for (const e of extras) {
      if (e.t === 'balcony') {
        g.k = KIND.plain; g.at(e.x, e.y, e.z, e.yaw);
        g.box(0, 0, 0, e.wd, 1.1, 0.16, trim);
        const rail = e.solid ? trim : [0.22, 0.24, 0.26], hw = e.wd / 2;
        if (e.solid) { g.box(0, -0.52, 0.16, e.wd, 0.06, 0.95, rail); for (const s of [-1, 1]) g.box(s * (hw - 0.03), 0, 0.16, 0.06, 1.0, 0.95, rail); }
        else {
          g.box(0, -0.52, 1.1, e.wd, 0.06, 0.06, rail); for (const s of [-1, 1]) g.box(s * (hw - 0.03), 0, 1.1, 0.06, 1.05, 0.06, rail);
          for (let k = 0; k <= 9; k++) g.box(-hw + 0.04 + k * (e.wd - 0.08) / 9, -0.52, 0.16, 0.03, 0.03, 0.95, rail);
        }
        if (r2.u() < 0.35) { g.k = KIND.leaf; g.box(0, -0.62, 0.85, e.wd * 0.8, 0.22, 0.3, [0.42, 0.52, 0.28]); }
        g.at();
      } else {
        g.k = KIND.plain;
        const [a, b, c, d] = e.q, L = (s, k, m) => add(mul(s, 1 - k), mul(m, k));
        for (let k = 0; k < 6; k++) { const col = k & 1 ? [0.92, 0.90, 0.85] : e.col; g.quad(L(a, k / 6, b), L(a, (k + 1) / 6, b), L(d, (k + 1) / 6, c), L(d, k / 6, c), col); }
        g.quad(add(a, [0, 0, -0.22]), add(b, [0, 0, -0.22]), b, a, e.col);
      }
    }
    g.seed = 0; g.k = 0;
  });
}
function inPoly(x, y, p) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  return c;
}

// ================================================================ vehicles
// Greenhouse: belt line from xa (rear) to xd (front), roof from xb to xc.
const CARS = {
  hatch: { L: 4.05, W: 1.76, H: 1.47, belt: 0.93, xa: -1.93, xb: -1.5, xc: 0.35, xd: 1.05 },
  sedan: { L: 4.65, W: 1.82, H: 1.44, belt: 0.93, xa: -1.75, xb: -0.95, xc: 0.3, xd: 1.1 },
  wagon: { L: 4.7, W: 1.82, H: 1.5, belt: 0.94, xa: -2.22, xb: -1.8, xc: 0.3, xd: 1.1 },
  suv: { L: 4.5, W: 1.88, H: 1.68, belt: 1.05, xa: -2.12, xb: -1.8, xc: 0.35, xd: 1.0 },
  van: { L: 5.3, W: 1.98, H: 2.0, belt: 1.15, xa: -2.58, xb: -2.5, xc: 1.15, xd: 1.85 },
};
const PAINT = [[0.86, 0.87, 0.88], [0.62, 0.64, 0.67], [0.16, 0.17, 0.19], [0.30, 0.32, 0.35], [0.20, 0.32, 0.52], [0.60, 0.13, 0.13], [0.82, 0.80, 0.74], [0.22, 0.36, 0.30], [0.78, 0.50, 0.20]];
// Local frame: x forward, y left, z up from the ground, origin at the centre.
function drawCar(g, m, paint) {
  const k = m.L / 4.6, q = m.belt / 0.93, hw = m.W / 2;
  const St = [[-2.3, 0.42, 0.72, 0.80], [-2.2, 0.28, 0.90, 0.92], [-1.4, 0.22, 0.95, 0.99], [0, 0.22, 0.93, 1.0], [1.0, 0.22, 0.91, 0.99], [1.75, 0.24, 0.80, 0.95], [2.15, 0.28, 0.70, 0.87], [2.3, 0.36, 0.58, 0.74]];
  if (m === CARS.van) { St[5][2] = 0.86; St[6][2] = 0.78; }
  const ring = ([x, zb, zt, s]) => { const w = hw * s, z = (v) => v * (v > 0.5 ? q : 1); return [[x * k, -w * 0.93, zb], [x * k, -w, (zb + zt) / 2], [x * k, -w * 0.97, z(zt) - 0.08], [x * k, -w * 0.86, z(zt)], [x * k, w * 0.86, z(zt)], [x * k, w * 0.97, z(zt) - 0.08], [x * k, w, (zb + zt) / 2], [x * k, w * 0.93, zb]]; };
  const R = St.map(ring);
  g.k = KIND.plain;
  for (let i = 0; i + 1 < R.length; i++) for (let j = 0; j < 7; j++) g.quad(R[i][j], R[i + 1][j], R[i + 1][j + 1], R[i][j + 1], paint);
  for (const [r, s] of [[R[0], -1], [R[R.length - 1], 1]]) for (let j = 1; j < 7; j++) g.tri(r[0], r[j], r[j + 1], paint, [s, 0, 0]);
  // Greenhouse: glass sides, painted roof and pillars.
  const wb = hw * 0.88, wt = hw * 0.72, zb = m.belt - 0.03, B = (x, s) => [x, s * wb, zb], T = (x, s) => [x, s * wt, m.H - 0.04], van = m === CARS.van, gl = [0.10, 0.13, 0.16];
  for (const s of [-1, 1]) {
    const o = s < 0 ? [B(m.xa, s), B(m.xd, s), T(m.xc, s), T(m.xb, s)] : [B(m.xd, s), B(m.xa, s), T(m.xb, s), T(m.xc, s)];
    g.k = van ? KIND.plain : KIND.glass; g.quad(...o, van ? paint : gl);
    if (van) { g.k = KIND.glass; const y = s * 0.012, P = (x, f) => [x, s * (wb + (wt - wb) * f) + y, zb + (m.H - 0.04 - zb) * f], v = [P(0.55, 0.08), P(1.6, 0.08), P(1.15, 0.8), P(0.55, 0.8)]; g.quad(...(s < 0 ? v : [v[1], v[0], v[3], v[2]]), gl); }
  }
  g.k = van ? KIND.plain : KIND.glass; g.quad(B(m.xa, 1), B(m.xa, -1), T(m.xb, -1), T(m.xb, 1), van ? paint : gl);
  g.k = KIND.glass; g.quad(B(m.xd, -1), B(m.xd, 1), T(m.xc, 1), T(m.xc, -1), gl);
  g.k = KIND.plain;
  const C = [[m.xb, -wt, m.H - 0.04], [m.xc, -wt, m.H - 0.04], [m.xc, wt, m.H - 0.04], [m.xb, wt, m.H - 0.04]], e = 0.82, I = C.map(([x, y]) => [(x - (m.xb + m.xc) / 2) * e + (m.xb + m.xc) / 2, y * e, m.H]);
  g.quad(...I, paint); for (let i = 0; i < 4; i++) g.quad(C[i], C[(i + 1) % 4], I[(i + 1) % 4], I[i], paint);
  const mid = (m.xa + m.xd) / 2;
  for (const s of [-1, 1]) {
    g.tube(B(m.xd, s), T(m.xc, s), 0.04, 0.035, paint, 5, false); g.tube(B(m.xa, s), T(m.xb, s), 0.06, 0.05, paint, 5, false);
    if (!van) g.tube(B(mid, s), T(mid + 0.02, s), 0.035, 0.035, [0.08, 0.08, 0.09], 5, false);
    g.box(m.xd - 0.25, s * (hw + 0.06), m.belt - 0.02, 0.12, 0.18, 0.13, paint);           // mirror
    for (const x of [-1.35 * k, 1.42 * k]) {                                                 // wheels
      const y = s * (hw - 0.09), yo = s * (hw + 0.012);
      g.tube([x, y - 0.1 * s, 0.33], [x, yo, 0.33], 0.4, 0.4, [0.05, 0.05, 0.06], 14);        // arch
      g.tube([x, y - 0.1 * s, 0.32], [x, yo + 0.015 * s, 0.32], 0.32, 0.32, [0.09, 0.09, 0.10], 14);
      g.tube([x, yo, 0.32], [x, yo + 0.025 * s, 0.32], 0.2, 0.17, [0.62, 0.63, 0.65], 8);
    }
    const f = R[6], r = R[1], hx = 2.2 * k;
    g.k = KIND.light; g.box(hx, s * hw * 0.66, 0.56 * q, 0.12, 0.34, 0.12, [0.95, 0.95, 0.90]); g.box(-2.24 * k, s * hw * 0.72, 0.66 * q, 0.10, 0.26, 0.16, [0.70, 0.07, 0.06]); g.k = KIND.plain;
  }
  g.box(2.28 * k, 0, 0.36, 0.08, hw * 1.1, 0.16, [0.08, 0.08, 0.09]);                         // grille
  for (const s of [-1, 1]) g.box(s * 2.32 * k, 0, 0.5, 0.03, 0.5, 0.11, [0.92, 0.92, 0.90]);  // plates
}
function addCar(w, x, y, yaw, rng) {
  const r = rng.u(), m = CARS[r < 0.34 ? 'hatch' : r < 0.52 ? 'sedan' : r < 0.74 ? 'wagon' : r < 0.92 ? 'suv' : 'van'], paint = PAINT[Math.floor(rng.u() * PAINT.length)];
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw), x0 = (m.xa + m.xb) / 2, x1 = (m.xc + m.xd) / 2, mx = (x0 + x1) / 2;
  w.objs.push(hidden(mkBox(x, y, z + 0.22, m.L * 0.97, m.W * 0.96, m.belt - 0.25, yaw, paint)),
    hidden(mkBox(x + c * mx, y + s * mx, z + m.belt - 0.05, x1 - x0, m.W * 0.8, m.H - m.belt + 0.04, yaw, paint)));
  w.models.push((g) => { g.at(x, y, z, yaw); drawCar(g, m, paint); g.at(); });
}

// ================================================================ vegetation
const LEAF = [[0.27, 0.44, 0.20], [0.33, 0.48, 0.22], [0.24, 0.40, 0.22], [0.40, 0.50, 0.24]];
// The first three draws fix trunk height, crown radius and trunk radius.
function addTree(w, x, y, rng, conifers = 0) {
  const z = w.T.h(x, y), h = 2.5 + rng.u() * 2, r = 1.6 + rng.u() * 1.6, tr0 = 0.2 + rng.u() * 0.15;
  const q = makeRng(Math.floor(Math.abs(x * 7919 + y * 104729) * 10)), bark = [0.36, 0.29, 0.22];
  if (q.u() < conifers) {
    const H = 6 + 2.2 * r, R = 0.75 * r + 0.5, col = [0.16 + 0.05 * q.u(), 0.32 + 0.06 * q.u(), 0.20], tiers = [];
    for (let k = 0; k < 4; k++) tiers.push(Object.assign({ type: 'cone', cx: x, cy: y, r: R * (1 - 0.2 * k), z0: z + 1.1 + (H - 1.1) * 0.2 * k, z1: z + 1.1 + (H - 1.1) * (0.4 + 0.2 * k), hide: true }, { br: R * (1 - 0.2 * k) }));
    w.objs.push(hidden(mkCyl(x, y, 0.18, z - 0.5, z + 2, bark)), ...tiers);
    w.models.push((g) => {
      g.k = KIND.plain; g.cyl(x, y, 0.2, 0.15, z - 0.3, z + 2, bark, 7); g.k = KIND.leaf; g.seed = q.u();
      for (const t of tiers) g.tube([x, y, t.z0], [x, y, t.z1], t.r, 0.02, col.map((c) => c * (0.9 + 0.2 * q.u())), 11);
      g.seed = 0;
    });
    return;
  }
  // Crown: a core and smaller clumps around it.
  const col = LEAF[Math.floor(q.u() * LEAF.length)], zc = z + h + r * 0.6, cl = [[x, y, zc, 0.74 * r]], m = 5 + Math.floor(q.u() * 2), a0 = q.u() * 6.3;
  for (let k = 0; k < m; k++) { const a = a0 + 2 * Math.PI * k / m, e = (q.u() - 0.45) * 0.9; cl.push([x + 0.58 * r * Math.cos(a) * Math.cos(e), y + 0.58 * r * Math.sin(a) * Math.cos(e), zc + 0.6 * r * Math.sin(e), (0.42 + 0.14 * q.u()) * r]); }
  cl.push([x + 0.1 * r, y, zc + 0.6 * r, 0.5 * r]);
  w.objs.push(hidden(mkCyl(x, y, tr0, z - 0.5, zc - 0.3 * r, bark)));
  for (const c of cl) w.objs.push(hidden(mkSph(...c, col)));
  w.models.push((g) => {
    const q2 = makeRng(Math.floor(x * 31 + y * 17) >>> 0);
    g.k = KIND.plain; g.cyl(x, y, tr0 * 1.15, tr0 * 0.7, z - 0.3, zc, bark, 8);
    for (const c of cl.slice(1, 5)) g.tube([x, y, z + h * 0.72], [c[0], c[1], c[2] - 0.2 * r], tr0 * 0.4, tr0 * 0.15, bark, 5, false);
    g.k = KIND.leaf; g.seed = q2.u();
    for (const c of cl) g.blob(...c, col.map((v) => v * (0.88 + 0.24 * q2.u())), q2, 0.09, 11, 7);
    g.seed = 0;
  });
}
function addBush(w, x, y, r, rng) {
  const z = w.T.h(x, y), col = LEAF[Math.floor(rng.u() * LEAF.length)], q = Math.floor(rng.u() * 1e6);
  w.objs.push(hidden(mkSph(x, y, z + 0.4 * r, r, col)));
  w.models.push((g) => { g.k = KIND.leaf; g.blob(x, y, z + 0.4 * r, r, col, makeRng(q), 0.1); });
}
function addRock(w, x, y, r, rng) {
  const z = w.T.h(x, y) - 0.3 * r, q = Math.floor(Math.abs(x * 911 + y * 313)), c = 0.9 + 0.2 * rng.u();
  w.objs.push(hidden(mkSph(x, y, z, r, COL.rock)));
  w.models.push((g) => { g.k = KIND.plaster; g.blob(x, y, z, r, COL.rock.map((v) => v * c), makeRng(q), 0.12, 9, 6); });
}

// ================================================================ street furniture (x, y on the ground; yaw: local x)
const METAL = [0.24, 0.26, 0.28], WOOD = [0.52, 0.36, 0.22];
// Lamp: the arm points along yaw.
function addLamp(w, x, y, yaw, H = 6.2) {
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw);
  w.objs.push(hidden(mkCyl(x, y, 0.09, z - 0.3, z + H, METAL)), hidden(mkBox(x + c * 0.95, y + s * 0.95, z + H - 0.12, 0.9, 0.3, 0.16, yaw, METAL)));
  w.models.push((g) => {
    g.k = KIND.plain; g.at(x, y, z, yaw); g.cyl(0, 0, 0.15, 0.13, -0.2, 0.9, METAL, 8); g.cyl(0, 0, 0.09, 0.06, 0.9, H, METAL, 8);
    g.tube([0, 0, H - 0.05], [0.6, 0, H + 0.02], 0.04, 0.035, METAL, 6); g.box(0.95, 0, H - 0.06, 0.9, 0.28, 0.1, METAL);
    g.k = KIND.light; g.box(0.98, 0, H - 0.1, 0.7, 0.22, 0.04, [1, 0.96, 0.82]); g.at();
  });
}
function addBench(w, x, y, yaw) {
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw);
  w.objs.push(hidden(mkBox(x, y, z + 0.36, 1.7, 0.46, 0.1, yaw, WOOD)), hidden(mkBox(x - s * 0.24, y + c * 0.24, z + 0.46, 1.7, 0.07, 0.42, yaw, WOOD)));
  w.models.push((g) => {
    g.k = KIND.plain; g.at(x, y, z, yaw);
    for (let k = 0; k < 4; k++) g.box(0, -0.17 + 0.115 * k, 0.42, 1.7, 0.09, 0.04, WOOD);
    for (let k = 0; k < 3; k++) g.box(0, 0.24 + 0.02 * k, 0.52 + 0.13 * k, 1.7, 0.03, 0.1, WOOD);
    for (const e of [-0.68, 0.68]) { g.box(e, 0, 0, 0.06, 0.42, 0.42, METAL); g.box(e, 0.24, 0.4, 0.06, 0.05, 0.48, METAL); }
    g.at();
  });
}
function addBin(w, x, y) {
  const z = w.T.h(x, y), col = [0.20, 0.34, 0.26];
  w.objs.push(hidden(mkCyl(x, y, 0.24, z - 0.1, z + 0.95, col)));
  w.models.push((g) => { g.k = KIND.plain; g.cyl(x, y, 0.21, 0.24, z, z + 0.85, col, 10); g.cyl(x, y, 0.26, 0.2, z + 0.85, z + 0.97, METAL, 10); });
}
function addBollard(w, x, y) {
  const z = w.T.h(x, y);
  w.objs.push(hidden(mkCyl(x, y, 0.08, z - 0.1, z + 0.95, METAL)));
  w.models.push((g) => { g.k = KIND.plain; g.cyl(x, y, 0.08, 0.07, z, z + 0.88, METAL, 8); g.cyl(x, y, 0.09, 0.03, z + 0.88, z + 0.97, METAL, 8); g.cyl(x, y, 0.082, 0.082, z + 0.7, z + 0.78, [0.92, 0.92, 0.9], 8); });
}
// Sign plate facing against yaw.
function addSign(w, x, y, yaw, rng) {
  const z = w.T.h(x, y), t = Math.floor(rng.u() * 4), c = Math.cos(yaw), s = Math.sin(yaw);
  w.objs.push(hidden(mkCyl(x, y, 0.035, z - 0.1, z + 2.7, METAL)), hidden(mkBox(x - c * 0.05, y - s * 0.05, z + 2.05, 0.05, 0.6, 0.6, yaw, METAL)));
  w.models.push((g) => {
    g.k = KIND.plain; g.at(x, y, z, yaw); g.cyl(0, 0, 0.035, 0.035, 0, 2.7, [0.6, 0.61, 0.62], 6);
    const disc = (x0, r, col, N = 20) => g.tube([x0, 0, 2.35], [x0 - 0.012, 0, 2.35], r, r, col, N);
    if (t === 0) { disc(-0.05, 0.3, [0.75, 0.08, 0.08]); disc(-0.064, 0.22, [0.95, 0.95, 0.95]); }
    else if (t === 1) { g.box(-0.05, 0, 2.05, 0.02, 0.6, 0.6, [0.10, 0.28, 0.62]); g.box(-0.065, 0.08, 2.15, 0.01, 0.08, 0.4, [0.95, 0.95, 0.95]); g.box(-0.065, -0.04, 2.36, 0.01, 0.2, 0.19, [0.95, 0.95, 0.95]); }
    else if (t === 2) { disc(-0.05, 0.3, [0.10, 0.28, 0.62]); disc(-0.064, 0.27, [0.75, 0.08, 0.08], 4); }
    else { g.tri([-0.05, 0.34, 2.62], [-0.05, -0.34, 2.62], [-0.05, 0, 2.05], [0.75, 0.08, 0.08], [-1, 0, 0]); g.tri([-0.06, 0.22, 2.56], [-0.06, -0.22, 2.56], [-0.06, 0, 2.17], [0.95, 0.95, 0.95], [-1, 0, 0]); }
    g.at();
  });
}
function addSignal(w, x, y, yaw, rng) {
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw), on = rng.u() < 0.5 ? 0 : 2;
  w.objs.push(hidden(mkCyl(x, y, 0.07, z - 0.2, z + 3.4, METAL)), hidden(mkBox(x - c * 0.16, y - s * 0.16, z + 2.4, 0.22, 0.3, 0.9, yaw, METAL)));
  w.models.push((g) => {
    g.k = KIND.plain; g.at(x, y, z, yaw); g.cyl(0, 0, 0.07, 0.07, 0, 3.4, [0.5, 0.52, 0.53], 8); g.box(-0.16, 0, 2.4, 0.2, 0.3, 0.9, [0.08, 0.10, 0.09]);
    const L = [[0.95, 0.12, 0.08], [0.95, 0.65, 0.10], [0.15, 0.85, 0.40]];
    for (let k = 0; k < 3; k++) { g.k = KIND.light; g.tube([-0.26, 0, 3.12 - 0.27 * k], [-0.275, 0, 3.12 - 0.27 * k], 0.1, 0.1, L[k].map((v) => (k === on ? v : v * 0.22)), 12); g.k = KIND.plain; g.box(-0.33, 0, 3.22 - 0.27 * k, 0.14, 0.22, 0.02, [0.08, 0.10, 0.09]); }
    g.at();
  });
}
// Advertising column.
function addColumn(w, x, y, rng) {
  const z = w.T.h(x, y), q = Math.floor(rng.u() * 1e6);
  w.objs.push(hidden(mkCyl(x, y, 0.62, z - 0.2, z + 3.2, METAL)));
  w.models.push((g) => {
    const r = makeRng(q); g.k = KIND.plain; g.cyl(x, y, 0.68, 0.66, z, z + 0.45, [0.45, 0.45, 0.44], 18); g.cyl(x, y, 0.6, 0.6, z + 0.45, z + 2.9, [0.86, 0.84, 0.78], 18);
    for (let k = 0; k < 12; k++) {
      const a0 = 2 * Math.PI * Math.floor(r.u() * 6) / 6 + 0.08, a1 = a0 + 0.85, zb = z + 0.6 + 1.15 * (k & 1), col = [0.25 + 0.7 * r.u(), 0.25 + 0.6 * r.u(), 0.25 + 0.6 * r.u()], R = 0.607 + 0.001 * k;
      for (let i = 0; i < 3; i++) { const p = (t, h) => [x + R * Math.cos(t), y + R * Math.sin(t), h], b0 = a0 + (a1 - a0) * i / 3, b1 = a0 + (a1 - a0) * (i + 1) / 3; g.quad(p(b0, zb), p(b1, zb), p(b1, zb + 1), p(b0, zb + 1), col); }
    }
    g.cyl(x, y, 0.74, 0.74, z + 2.9, z + 3.0, [0.25, 0.36, 0.30], 18); g.cyl(x, y, 0.72, 0.12, z + 3.0, z + 3.35, [0.25, 0.36, 0.30], 18);
  });
}
function addPlanter(w, x, y, yaw, rng) {
  const z = w.T.h(x, y), q = Math.floor(rng.u() * 1e6), c = Math.cos(yaw), s = Math.sin(yaw);
  w.objs.push(hidden(mkBox(x, y, z - 0.05, 1.5, 0.6, 0.6, yaw, COL.concrete)));
  for (const e of [-0.4, 0.4]) w.objs.push(hidden(mkSph(x + c * e, y + s * e, z + 0.68, 0.33, COL.canopy)));
  w.models.push((g) => {
    const r = makeRng(q); g.at(x, y, z, yaw); g.k = KIND.plaster; g.box(0, 0, 0, 1.5, 0.6, 0.55, [0.60, 0.58, 0.55], [0.28, 0.22, 0.17]);
    g.k = KIND.leaf; for (const e of [-0.4, 0.4]) g.blob(e, 0, 0.68, 0.33, LEAF[Math.floor(r.u() * 4)], r, 0.12, 8, 5);
    g.k = KIND.plain; for (let k = 0; k < 9; k++) g.blob(-0.65 + 1.3 * r.u(), -0.25 + 0.5 * r.u(), 0.82 + 0.15 * r.u(), 0.05, [0.85, 0.25 + 0.5 * r.u(), 0.35], r, 0, 5, 3);
    g.at();
  });
}
function addCafe(w, x, y, rng) {
  const z = w.T.h(x, y), col = AWN[Math.floor(rng.u() * AWN.length)], a0 = rng.u() * 6;
  w.objs.push(hidden(mkCyl(x, y, 0.03, z, z + 2.5, METAL)), hidden(mkCyl(x, y, 0.38, z + 0.7, z + 0.75, METAL)), { type: 'cone', cx: x, cy: y, r: 1.4, z0: z + 2.15, z1: z + 2.75, br: 1.4, hide: true });
  const ch = [0, 1, 2].map((k) => [x + 0.85 * Math.cos(a0 + 2.1 * k), y + 0.85 * Math.sin(a0 + 2.1 * k), a0 + 2.1 * k]);
  for (const [cx, cy, a] of ch) w.objs.push(hidden(mkBox(cx, cy, z + 0.4, 0.42, 0.42, 0.06, a, WOOD)), hidden(mkBox(cx + 0.2 * Math.cos(a), cy + 0.2 * Math.sin(a), z + 0.46, 0.04, 0.42, 0.42, a, WOOD)));
  w.models.push((g) => {
    g.k = KIND.plain; g.cyl(x, y, 0.03, 0.03, z, z + 2.6, METAL, 6); g.cyl(x, y, 0.38, 0.38, z + 0.71, z + 0.75, [0.85, 0.84, 0.82], 16); g.cyl(x, y, 0.25, 0.25, z, z + 0.05, METAL, 10);
    for (let k = 0; k < 8; k++) { const p = (i) => [x + 1.4 * Math.cos(i * Math.PI / 4), y + 1.4 * Math.sin(i * Math.PI / 4), z + 2.15], c2 = k & 1 ? [0.93, 0.91, 0.86] : col, up = [x, y, z + 2.75]; g.tri(p(k), p(k + 1), up, c2); const d = [0, 0, -0.15]; g.quad(add(p(k), d), add(p(k + 1), d), p(k + 1), p(k), c2); }
    for (const [cx, cy, a] of ch) { g.at(cx, cy, z, a); g.box(0, 0, 0.42, 0.42, 0.42, 0.04, WOOD); g.box(0.2, 0, 0.5, 0.03, 0.42, 0.38, WOOD); for (const i of [-0.18, 0.18]) for (const j of [-0.18, 0.18]) g.box(i, j, 0, 0.03, 0.03, 0.42, METAL); g.at(); }
  });
}
function addHut(w, x, y, yaw, rng) {
  const c = Math.cos(yaw), s = Math.sin(yaw), P = [[-2.5, -3.5], [2.5, -3.5], [2.5, 3.5], [-2.5, 3.5]].map(([a, b]) => [x + c * a - s * b, y + s * a + c * b]);
  const z = w.T.h(x, y), H = 3, R = 1.8, l = (a, b, h) => [x + c * a - s * b, y + s * a + c * b, z + h];
  w.objs.push(hidden(mkBox(x, y, z - 1.2, 5, 7, H + 1.2, yaw, COL.hut)));
  const A = [l(-3, -3.9, H - 0.3), l(3, -3.9, H - 0.3), l(3, 3.9, H - 0.3), l(-3, 3.9, H - 0.3), l(0, -3.9, H + R), l(0, 3.9, H + R)];
  w.objs.push(mkTri(A[0], A[4], A[5]), mkTri(A[0], A[5], A[3]), mkTri(A[1], A[2], A[5]), mkTri(A[1], A[5], A[4]), mkTri(l(-2.5, -3.5, H), l(2.5, -3.5, H), l(0, -3.5, H + R - 0.2)), mkTri(l(2.5, 3.5, H), l(-2.5, 3.5, H), l(0, 3.5, H + R - 0.2)));
  w.models.push((g) => {
    g.at(x, y, z, yaw); g.k = KIND.plain; g.box(0, 0, -1.2, 5.1, 7.1, 1.4, [0.50, 0.48, 0.45]);
    for (let k = 0; k < 12; k++) g.box(0, 0, 0.2 + k * 0.235, k & 1 ? 5 : 5.06, k & 1 ? 7 : 7.06, 0.235, WOOD.map((v) => v * (0.9 + 0.15 * (k & 1))));
    for (const e of [-1, 1]) { const y0 = e * 3.5, t = [[-2.5 * -e, y0, H], [2.5 * -e, y0, H], [0, y0, H + R - 0.2]]; g.tri(...(e < 0 ? [[-2.5, y0, H], [2.5, y0, H], [0, y0, H + R - 0.2]] : [t[1], t[0], t[2]].reverse()), WOOD, [0, e, 0]); }
    g.k = KIND.tiles; g.quad([-3, 3.9, H - 0.3], [-3, -3.9, H - 0.3], [0, -3.9, H + R], [0, 3.9, H + R], [0.42, 0.26, 0.20], [0, 0, 7.8, 3.7]); g.quad([3, -3.9, H - 0.3], [3, 3.9, H - 0.3], [0, 3.9, H + R], [0, -3.9, H + R], [0.42, 0.26, 0.20], [0, 0, 7.8, 3.7]);
    g.k = KIND.plain; g.box(2.54, 0.9, 0.2, 0.06, 1, 2.1, [0.30, 0.20, 0.14]); g.box(1.2, 1.5, H + 0.6, 0.6, 0.6, 1.9, [0.5, 0.45, 0.42]);
    for (const [px, py] of [[2.56, -1.6], [-2.56, 0], [-2.56, 2]]) { g.k = KIND.plain; g.box(px, py, 1.1, 0.04, 1.2, 1.1, [0.9, 0.88, 0.82]); g.k = KIND.glass; g.box(px * 1.006, py, 1.2, 0.04, 1.0, 0.9, [0.15, 0.2, 0.24]); }
    g.at();
  });
}

// ================================================================ placing cars and furniture along streets
// lines: [{ p: polyline, hw: half width, lane: room for parked cars }]. Nothing is put closer to the drive than the car needs.
function furnish(w, lines, rng, { near = 50, inBuilding = () => false, wallDist = () => Infinity, taken = [], cafes = 0.05 } = {}) {
  const segs = [];
  for (const l of lines) for (let i = 0; i + 1 < l.p.length; i++) segs.push([l.p[i], l.p[i + 1], l.hw]);
  const roadGap = (x, y) => { let m = Infinity; for (const [a, b, hw] of segs) { const ex = b[0] - a[0], ey = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey + 1e-9))); m = Math.min(m, Math.hypot(x - a[0] - t * ex, y - a[1] - t * ey) - hw); } return m; };
  const ok = (x, y, r, gap) => {
    const dp = distToPath(x, y, w.wps);
    if (dp > near || dp < 3.4 + r) return false;
    for (const [a, b, q] of taken) if (Math.hypot(x - a, y - b) < q + r) return false;
    return roadGap(x, y) >= gap && wallDist(x, y) > r + 0.15 && !inBuilding(x, y);
  };
  for (const l of lines) {
    let s = 0, next = 4 + 4 * rng.u(), k = 0;
    for (let i = 0; i + 1 < l.p.length; i++) {
      const a = l.p[i], b = l.p[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, yaw = Math.atan2(uy, ux);
      for (; next < s + L; next += 5.8, k++) for (const side of [-1, 1]) {
        const at = (o, e = 0) => [a[0] + ux * (next - s + e) - uy * side * o, a[1] + uy * (next - s + e) + ux * side * o], q = rng.u(), q2 = rng.u();
        if ((k + (side > 0 ? 2 : 0)) % 5 === 0) { const [x, y] = at(l.hw + 2.7, 2.8); if (ok(x, y, 0.15, 0.4)) { addLamp(w, x, y, yaw - side * Math.PI / 2); taken.push([x, y, 0.3]); } }
        if (l.lane && q < 0.5) {
          const [x, y] = at(Math.max(l.hw + 1.15, 4.6)), c = ux * 1.4, d = uy * 1.4;
          if (ok(x, y, 1.0, 0.95) && ok(x + c, y + d, 1.0, 0.95) && ok(x - c, y - d, 1.0, 0.95)) { addCar(w, x, y, yaw + (side > 0 ? Math.PI : 0) + 0.04 * (q2 - 0.5), rng); for (const e of [-1.4, 0, 1.4]) taken.push([x + ux * e, y + uy * e, 1.05]); }
          continue;
        }
        const [x, y] = at(l.hw + 2.9);
        if (q < 0.58) { if (ok(x, y, 0.9, 0.6)) { addBench(w, x, y, yaw + (side > 0 ? 0 : Math.PI)); taken.push([x, y, 0.9]); const [bx, by] = at(l.hw + 2.9, 1.4); if (ok(bx, by, 0.25, 0.5)) { addBin(w, bx, by); taken.push([bx, by, 0.3]); } } }
        else if (q < 0.64) { if (ok(x, y, 0.8, 0.6)) { addPlanter(w, x, y, yaw, rng); taken.push([x, y, 0.9]); } }
        else if (q < 0.72) { const [sx, sy] = at(l.hw + 0.5); if (ok(sx, sy, 0.3, 0.4)) { addSign(w, sx, sy, yaw + (side > 0 ? Math.PI : 0), rng); taken.push([sx, sy, 0.3]); } }
        else if (q < 0.74) { if (ok(x, y, 0.7, 0.6)) { addColumn(w, x, y, rng); taken.push([x, y, 0.8]); } }
        else if (q < 0.74 + cafes) { if (ok(x, y, 1.4, 0.5)) { addCafe(w, x, y, rng); taken.push([x, y, 1.5]); } }
        else if (q < 0.9) for (const e of [-1.5, 0, 1.5]) { const [bx, by] = at(l.hw + 0.4, e); if (ok(bx, by, 0.1, 0.3)) { addBollard(w, bx, by); taken.push([bx, by, 0.2]); } }
      }
      s += L;
    }
  }
}
