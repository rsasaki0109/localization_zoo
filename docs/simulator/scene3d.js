// Models for the 3D simulator (lidar3d.html): buildings with roofs, cars, trees and street furniture.
// Every model adds (a) simple shapes to world.objs, which the LiDAR and the camera occlusion test are ray-cast against,
// and (b) a function in world.models that draws the detailed mesh. Shapes marked `hide` are covered by a mesh.
// Uses the vector helpers of lidar3d.html.
'use strict';

// ================================================================ mesh builder
// Vertex: position (3 float), normal (3 int8) + seed (int8), colour (3 uint8) + kind (uint8), uv (2 float) = 28 bytes.
const KIND = { plain: 0, facade: 1, asphalt: 2, leaf: 3, tiles: 4, glass: 5, light: 6, paving: 7, grass: 8, plaster: 9, curtain: 10, paint: 11, water: 12, blob: 13, leaves: 14, bark: 15, mark: 16, blade: 17, tunnel: 18, rock: 19 };
class Geo {
  constructor(cap = 1 << 15) { this.n = 0; this.ni = 0; this.ix = new Uint32Array(cap); this.k = 0; this.seed = 0; this.M = null; this.grow(cap); }
  grow(cap) {
    const b = new ArrayBuffer(cap * 28), old = this.u8;
    this.f32 = new Float32Array(b); this.i8 = new Int8Array(b); this.u8 = new Uint8Array(b); this.cap = cap;
    if (old) this.u8.set(old.subarray(0, this.n * 28));
  }
  index(...v) {
    if (this.ni + v.length > this.ix.length) { const o = this.ix; this.ix = new Uint32Array(o.length * 2); this.ix.set(o); }
    for (const i of v) this.ix[this.ni++] = i;
  }
  indices() { return this.ix.subarray(0, this.ni); }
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
    const s = Array.isArray(n[0]), i = this.n;
    this.vert(a, s ? n[0] : n, col, ...(ua || [0, 0])); this.vert(b, s ? n[1] : n, col, ...(ub || [0, 0])); this.vert(c, s ? n[2] : n, col, ...(uc || [0, 0]));
    this.index(i, i + 1, i + 2);
  }
  // uv = [u0, v0, u1, v1] over a→b, a→d.
  quad(a, b, c, d, col, uv, n) {
    const [u0, v0, u1, v1] = uv || [0, 0, 1, 1];
    if (!n) { n = cross(sub(c, a), sub(d, b)); const l = norm(n); if (l < 1e-9) return; n = mul(n, 1 / l); }
    const s = Array.isArray(n[0]), i = this.n;
    this.vert(a, s ? n[0] : n, col, u0, v0); this.vert(b, s ? n[1] : n, col, u1, v0); this.vert(c, s ? n[2] : n, col, u1, v1); this.vert(d, s ? n[3] : n, col, u0, v1);
    this.index(i, i + 1, i + 2, i, i + 2, i + 3);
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
  // Smooth surface through a grid of points; side = 1 if rows × columns point outwards.
  sheet(G, col, side = 1) {
    const n = G.length, m = G[0].length, N = G.map((r, i) => r.map((_, j) => {
      const a = sub(G[Math.min(n - 1, i + 1)][j], G[Math.max(0, i - 1)][j]), b = sub(r[Math.min(m - 1, j + 1)], r[Math.max(0, j - 1)]), c = mul(cross(a, b), side), l = norm(c);
      return l > 1e-9 ? mul(c, 1 / l) : [0, 0, 1];
    }));
    for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < m; j++) this.quad(G[i][j], G[i + 1][j], G[i + 1][j + 1], G[i][j + 1], col, null, [N[i][j], N[i + 1][j], N[i + 1][j + 1], N[i][j + 1]]);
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
// The near version of a wall. Openings lie where the facade shader draws them, set back behind the wall; the panes keep the shader's
// frames and rooms. a: left lower corner, u: direction along the wall. The LiDAR sees the flat wall.
const SHOPS = ['CAFE', 'BAKERY', 'BOOKS', 'ICP BAR', 'LOAM', 'KISS CAFE', 'OPTIK', 'FLORIST', 'MARKET', 'SALON', 'PIZZERIA', 'RADIO', 'ATELIER', 'VOXEL'];
function drawFacade(g, f) {
  const { a, u, L, nb, ns, sh, base, z1, wallC, trim, seed } = f, bw = L / nb, id = Math.round(seed * 127), style = id % 4, H = z1 - base, brick = seed > 0.40 && seed < 0.56, kind = f.kind;
  const P = (s, d, z) => [a[0] + u[0] * s + u[1] * d, a[1] + u[1] * s - u[0] * d, z], white = trim.map((c) => Math.min(1, c * 1.05)), shade = wallC.map((c) => c * 0.80);
  // A bar on the wall from depth 0 to d, without its back; uv for the front face.
  const bar = (s0, s1, za, zb, d, col, uv, d0 = 0) => {
    g.quad(P(s0, d, za), P(s1, d, za), P(s1, d, zb), P(s0, d, zb), col, uv || [0, 0, s1 - s0, zb - za]); g.quad(P(s0, d, zb), P(s1, d, zb), P(s1, d0, zb), P(s0, d0, zb), col); g.quad(P(s0, d0, za), P(s1, d0, za), P(s1, d, za), P(s0, d, za), col);
    g.quad(P(s0, d0, za), P(s0, d, za), P(s0, d, zb), P(s0, d0, zb), col); g.quad(P(s1, d, za), P(s1, d0, za), P(s1, d0, zb), P(s1, d, zb), col);
  };
  if (kind === KIND.curtain) {
    g.quad(P(0, 0, base), P(L, 0, base), P(L, 0, z1), P(0, 0, z1), wallC, [0, 0, nb, ns]);
    g.k = KIND.paint; const al = [0.60, 0.62, 0.64], step = id % 2 ? 1 : 3; for (let k = 0; k <= nb * 3; k += step) bar(Math.max(0, k * bw / 3 - 0.035), Math.min(L, k * bw / 3 + 0.035), base + (k % 3 ? sh : 0), z1, id % 2 ? 0.10 : 0.22, al);
    g.k = KIND.plain; for (let q = 1; q <= ns; q++) bar(0, L, base + q * sh - 0.05, base + q * sh + 0.05, id % 2 ? 0.16 : 0.07, al);
    const m = Math.floor(nb / 2) * bw; if (L > 9) { bar(m, m + bw, base + 0.86 * sh, base + 0.92 * sh, 1.5, [0.30, 0.31, 0.33]); }
    return;
  }
  const cell = (m, q) => {
    const sp = seed > 0.7 && q === 0, door = !sp && q === 0 && (m + id) % 4 === 0;
    return sp ? [0.06, 0.12, 0.94, 0.78, 0.22] : door ? [0.30, 0, 0.70, 0.74, 0.26] : [0.25, 0.32, 0.75, 0.78, 0.17];
  };
  for (let m = 0; m < nb; m++) for (let q = 0; q < ns; q++) {
    const [x0, y0, x1, y1, d] = cell(m, q), S = (x) => (m + x) * bw, Z = (y) => base + (q + y) * sh, face = (e, k, b, t, dd) => g.quad(P(S(e), dd, Z(b)), P(S(k), dd, Z(b)), P(S(k), dd, Z(t)), P(S(e), dd, Z(t)), wallC, [m + e, q + b, m + k, q + t]);
    g.k = kind; face(0, x0, 0, 1, 0); face(x1, 1, 0, 1, 0); if (y0 > 0) face(x0, x1, 0, y0, 0); face(x0, x1, y1, 1, 0); face(x0, x1, y0, y1, -d);
    g.k = KIND.plaster; const E = (sa, za, sb, zb) => g.quad(P(sa, 0, za), P(sb, 0, zb), P(sb, -d, zb), P(sa, -d, za), white);
    const s0 = S(x0), s1 = S(x1), za = Z(y0), zb = Z(y1); g.quad(P(s0, 0, za), P(s0, -d, za), P(s0, -d, zb), P(s0, 0, zb), white); g.quad(P(s1, -d, za), P(s1, 0, za), P(s1, 0, zb), P(s1, -d, zb), white); g.quad(P(s0, 0, za), P(s1, 0, za), P(s1, -d, za), P(s0, -d, za), white); g.quad(P(s0, -d, zb), P(s1, -d, zb), P(s1, 0, zb), P(s0, 0, zb), shade);
    if (seed > 0.7 && q === 0) { g.k = KIND.plain; bar(S(0.05), S(0.95), Z(0.10), Z(0.125), 0.05, [0.30, 0.31, 0.32]); continue; }
    if (y0 === 0) { g.k = KIND.plaster; bar(s0 - 0.1, s1 + 0.1, base - 0.1, base + 0.10, 0.32, [0.66, 0.65, 0.62]); bar(s0 - 0.18, s1 + 0.18, zb + 0.08, zb + 0.18, 0.42, white); for (const s of [s0 - 0.12, s1 + 0.04]) bar(s, s + 0.08, zb - 0.16, zb + 0.08, 0.26, white); continue; }
    g.k = KIND.plaster; bar(s0 - 0.16, s1 + 0.16, za - 0.13, za - 0.02, 0.14, white);                                                    // sill
    if (seed > 0.14 && seed < 0.34 && q > 0) { g.k = kind; for (const x of [0.115, 0.765]) bar(S(x), S(x + 0.12), Z(0.315), Z(0.785), 0.055, shade, [m + x, q + 0.315, m + x + 0.12, q + 0.785]); } // shutters
    g.k = KIND.plaster;
    if (style === 1 && q === 1 || style === 2 && q > 0 && q < 3 && (m + q) % 2 === 0) {                                                  // pediment
      const c = (s0 + s1) / 2, e = (s1 - s0) / 2 + 0.22, zp = zb + 0.10; bar(c - e, c + e, zp, zp + 0.08, 0.17, white); const A = P(c - e, 0.17, zp + 0.08), B = P(c + e, 0.17, zp + 0.08), C = P(c, 0.17, zp + 0.42);
      g.tri(A, B, C, white); g.quad(B, P(c + e, 0, zp + 0.08), P(c, 0, zp + 0.42), C, white); g.quad(P(c - e, 0, zp + 0.08), A, C, P(c, 0, zp + 0.42), white);
    } else if (q > 0 || style < 2) { bar(s0 - 0.20, s1 + 0.20, zb + 0.13, zb + 0.22, 0.13, white); if (brick) { g.k = KIND.plaster; bar((s0 + s1) / 2 - 0.09, (s0 + s1) / 2 + 0.09, zb - 0.02, zb + 0.24, 0.16, white); } }
  }
  g.k = KIND.plaster;
  if (style !== 3) for (let q = 2; q < ns; q++) if (style === 1 || q === ns - 1) bar(0, L, base + q * sh - 0.07, base + q * sh + 0.03, 0.07, trim);
  if (style === 0 || style === 2 || brick) for (const e of [0, 1]) for (let k = 0, z = base + sh + 0.08; z + 0.45 < z1 - 0.45; k++, z += 0.48) { const wd = k & 1 ? 0.62 : 0.40; if (L > 6) bar(e ? L - wd : 0, e ? L : wd, z, z + 0.44, 0.045, trim); } // quoins
  if (L > 3) { bar(0, L, z1 - 0.62, z1 - 0.54, 0.07, trim); const m = Math.round(L / (style & 1 ? 0.45 : 0.9)); for (let k = 0; k < m; k++) { const s = (k + 0.5) * L / m; bar(s - 0.07, s + 0.07, z1 - 0.46, z1 - 0.22, 0.26, white); } } // brackets under the eaves
  if (f.top) { g.k = KIND.paint; g.tube(P(0, 0.40, z1 + 0.04), P(L, 0.40, z1 + 0.04), 0.075, 0.075, [0.42, 0.44, 0.45], 7); }           // gutter
  if (seed > 0.7 && ns > 1) {                                                                                                            // shop front: fascia board, lettering, lamps
    const dark = mul([0.20, 0.23, 0.26], 0.9), ink = f.rng.u() < 0.5 ? [0.95, 0.90, 0.76] : [0.90, 0.72, 0.36], zs = base + 0.83 * sh, k = Math.max(1, Math.round(nb / 4)); g.k = KIND.plain;
    bar(0.05, L - 0.05, zs - 0.05, base + 0.965 * sh, 0.09, dark); bar(0, L, base + 0.965 * sh, base + 0.99 * sh, 0.17, trim);
    for (let i = 0; i < k; i++) {
      const t = SHOPS[Math.floor(f.rng.u() * SHOPS.length)], hh = 0.10 * sh, cw = hh * 0.80, s0 = (i + 0.5) * L / k - t.length * cw / 2; if (t.length * cw > L / k - 0.3 || f.awn.some(([p, q]) => q > s0 - 0.1 && p < s0 + t.length * cw + 0.1)) continue;
      [...t].forEach((c, j) => { for (const [x, y, X, Y] of GLYPH[c]) { const A = [s0 + j * cw + x * hh * 0.27, zs + y * hh / 4], B = [s0 + j * cw + X * hh * 0.27, zs + Y * hh / 4], l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, e = [(B[0] - A[0]) / l * 0.018, (B[1] - A[1]) / l * 0.018], V = (q, i1, i2) => P(q[0] + i1 * e[0] - i2 * e[1], 0.105, q[1] + i1 * e[1] + i2 * e[0]); g.quad(V(A, -1, -1), V(B, 1, -1), V(B, 1, 1), V(A, -1, 1), ink); } });
    }
  }
}
function addBuilding(w, p, base, h, rng, o = {}) {
  const n = p.length, ns = Math.max(1, Math.round(h / 3.2)), sh = h / ns, shared = o.shared || p.map(() => false), near = o.near !== false;
  const seed0 = Math.floor(rng.u() * 127) / 127, seed = o.seed === undefined ? seed0 : Math.floor(o.seed * 127) / 127, wall0 = PLASTER[Math.floor(rng.u() * PLASTER.length)].map((c) => c * (0.92 + 0.1 * rng.u())), wallC = o.col || wall0;
  const roofC = ROOFS[Math.floor(rng.u() * ROOFS.length)], shop = seed > 0.7 && ns > 1 && !o.kind, area = area2(p) / 2, z1 = base + h, low = o.low || 0.5;
  // Roof: the free edges slope inwards at one angle, party walls stay upright and become gables.
  let top = null, hr = 0;
  const off = shared.map((s) => (s ? 0 : 1)), unit = p.map((a, i) => { const b = p[(i + 1) % n], L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; });
  for (let k = 0; k < 2 * n; k++) { const i = k % n, j = (i + 1) % n; if (Math.abs(unit[i][0] * unit[j][1] - unit[i][1] * unit[j][0]) < 0.06) off[i] = off[j] = Math.max(off[i], off[j]); }
  if (o.pitch === undefined ? area < 1400 && h < 17 && h > 3 && rng.u() < 0.93 : o.pitch) {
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
    if (ns >= 3 && !o.kind && rng.u() < 0.45) {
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
  // Walls that can be seen from the drive get carved windows and mouldings in the near version.
  const carve = p.map((a, i) => {
    const b = p[(i + 1) % n], x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, nx = unit[i][1], ny = -unit[i][0];
    if (!near || shared[i] || !w.wps || Math.hypot(b[0] - a[0], b[1] - a[1]) < 2) return false;
    const d = distToPath(x + 6 * nx, y + 6 * ny, w.wps); return d < 32 && d < distToPath(x - 6 * nx, y - 6 * ny, w.wps) + 1;
  });
  const model = (g, simple) => {
    const r2 = makeRng(ds), trim = wallC.map((c) => Math.min(1, c * 1.12 + 0.03)), stone = wallC.map((c) => c * 0.62);
    g.seed = seed;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = p[i], c = p[j], L = Math.hypot(c[0] - a[0], c[1] - a[1]), nb = shared[i] || L < 2 ? 0 : Math.max(1, Math.round(L / 3.4));
      const [ux, uy] = unit[i], nx = uy, ny = -ux;
      g.k = KIND.plaster;
      g.quad([...a, base - low], [...c, base - low], [...c, base], [...a, base], stone, [0, 0, L, low]);
      g.k = nb ? o.kind || KIND.facade : KIND.plaster;
      if (carve[i] && !simple) drawFacade(g, { a, u: unit[i], L, nb, ns, sh, base, z1, wallC, trim, seed, kind: g.k, shop, top: !!top, awn: extras.filter((e) => e.t === 'awning').map((e) => [e.q[3], e.q[2]].map((v) => (v[0] - a[0]) * ux + (v[1] - a[1]) * uy).concat(Math.abs((e.q[3][0] - a[0]) * nx + (e.q[3][1] - a[1]) * ny))).filter((v) => v[2] < 0.3), rng: makeRng(ds + i) });
      else g.quad([...a, base], [...c, base], [...c, z1], [...a, z1], wallC, nb ? [0, 0, nb, ns] : [0, 0, L, h]);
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
        if (e.solid) { const pc = rail.map((c) => c * 0.88); g.box(0, -0.53, 1.09, e.wd + 0.06, 0.13, 0.05, [0.62, 0.62, 0.60]); for (let k = 0; k < 3; k++) g.quad([-hw + e.wd * (k + 0.1) / 3, -0.553, 0.28], [-hw + e.wd * (k + 0.9) / 3, -0.553, 0.28], [-hw + e.wd * (k + 0.9) / 3, -0.553, 0.98], [-hw + e.wd * (k + 0.1) / 3, -0.553, 0.98], pc); g.box(0, -0.52, 0.16, e.wd, 0.06, 0.95, rail); for (const s of [-1, 1]) g.box(s * (hw - 0.03), 0, 0.16, 0.06, 1.0, 0.95, rail); }
        else {
          g.box(0, -0.52, 1.1, e.wd, 0.06, 0.06, rail); for (const s of [-1, 1]) g.box(s * (hw - 0.03), 0, 1.1, 0.06, 1.05, 0.06, rail);
          for (let k = 0; k <= 9; k++) g.box(-hw + 0.04 + k * (e.wd - 0.08) / 9, -0.52, 0.16, 0.03, 0.03, 0.95, rail);
        }
        if (r2.u() < 0.35) { const fl = [[0.75, 0.16, 0.22], [0.86, 0.80, 0.76], [0.62, 0.24, 0.50]][Math.floor(r2.u() * 3)], m = Math.round(e.wd * 2); g.box(0, -0.66, 0.90, e.wd * 0.82, 0.17, 0.16, [0.45, 0.30, 0.22]);
          if (simple) { g.k = KIND.leaf; g.box(0, -0.66, 1.06, e.wd * 0.8, 0.22, 0.16, [0.36, 0.46, 0.24]); } else { const cl = Array.from({ length: m }, (_, i) => [e.wd * 0.8 * ((i + 0.5) / m - 0.5), -0.68, 1.10, 0.15]); foliage(g, cl, [0.32, 0.46, 0.22], r2, 26 * m, 0.09, []); foliage(g, cl.filter((_, i) => i % 2 === 0), fl, r2, 7 * m, 0.045, []); g.seed = seed; } }
        g.at();
      } else {
        g.k = KIND.plain;
        const [a, b, c, d] = e.q, L = (s, k, m) => add(mul(s, 1 - k), mul(m, k));
        for (let k = 0; k < 6; k++) { const col = k & 1 ? [0.92, 0.90, 0.85] : e.col; g.quad(L(a, k / 6, b), L(a, (k + 1) / 6, b), L(d, (k + 1) / 6, c), L(d, k / 6, c), col); }
        g.quad(add(a, [0, 0, -0.22]), add(b, [0, 0, -0.22]), b, a, e.col);
      }
    }
    g.seed = 0; g.k = 0;
  };
  if (carve.some((c) => c)) model.near = [p[0][0], p[0][1]];
  w.models.push(model);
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
const PAINT = [[0.90, 0.90, 0.89], [0.12, 0.12, 0.13], [0.48, 0.50, 0.53], [0.88, 0.88, 0.87], [0.22, 0.23, 0.25], [0.70, 0.71, 0.73],
  [0.86, 0.87, 0.88], [0.62, 0.64, 0.67], [0.16, 0.17, 0.19], [0.30, 0.32, 0.35], [0.20, 0.32, 0.52], [0.60, 0.13, 0.13], [0.82, 0.80, 0.74], [0.22, 0.36, 0.30], [0.78, 0.50, 0.20]];
// How each type is drawn; the outer sizes stay those of CARS, which the sensors use.
// nose: height of the bonnet's front edge; fr, rr: overhangs from the bumpers to the axles; r: wheel radius; pb, pc: B and C pillars;
// nf, nr: exponents of the rounded plan at the front and the rear (larger: squarer); bar: tail lamps joined by a strip.
const CAR_LOOK = {
  hatch: { nose: 0.79, fr: 0.82, rr: 0.70, r: 0.325, pb: -0.40, pc: -1.26, nf: 5, nr: 5.5, wheel: 0 },
  sedan: { nose: 0.76, fr: 0.88, rr: 1.00, r: 0.335, pb: -0.26, pc: -1.10, boot: 0.06, nf: 5, nr: 5.2, wheel: 1, bar: true },
  wagon: { nose: 0.79, fr: 0.90, rr: 0.95, r: 0.340, pb: -0.28, pc: -1.18, bars: true, nf: 5.2, nr: 6, wheel: 1, bar: true },
  suv: { nose: 0.96, fr: 0.88, rr: 0.88, r: 0.375, pb: -0.30, pc: -1.16, bars: true, clad: true, nf: 6, nr: 6.5, wheel: 0, bar: true },
  van: { nose: 0.98, fr: 0.92, rr: 1.00, r: 0.345, pb: 0.46, van: true, nf: 5, nr: 9, wheel: 2 },
};
// Smooth curve through points with increasing x, without overshoot (monotone cubic).
function curve(P) {
  const n = P.length, d = P.slice(1).map((p, i) => (p[1] - P[i][1]) / (p[0] - P[i][0])), m = P.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i])));
  return (x) => {
    if (x <= P[0][0]) return P[0][1]; if (x >= P[n - 1][0]) return P[n - 1][1];
    let i = 0; while (x > P[i + 1][0]) i++;
    const h = P[i + 1][0] - P[i][0], t = (x - P[i][0]) / h, u = 1 - t;
    return P[i][1] * (1 + 2 * t) * u * u + P[i + 1][1] * (3 - 2 * t) * t * t + h * t * u * (m[i] * u - m[i + 1] * t);
  };
}
// Strokes on a 2 × 4 grid for the number plate and the shop signs.
const GLYPH = {
  A: [[0, 0, 0, 3], [0, 3, 1, 4], [1, 4, 2, 3], [2, 3, 2, 0], [0, 1.7, 2, 1.7]], B: [[0, 0, 0, 4], [0, 4, 1.6, 4], [1.6, 4, 1.6, 2.1], [0, 2.1, 2, 2.1], [2, 2.1, 2, 0], [2, 0, 0, 0]], C: [[2, 4, 0, 4], [0, 4, 0, 0], [0, 0, 2, 0]], D: [[0, 0, 0, 4], [0, 4, 1.4, 4], [1.4, 4, 2, 3.2], [2, 3.2, 2, 0.8], [2, 0.8, 1.4, 0], [1.4, 0, 0, 0]],
  E: [[2, 4, 0, 4], [0, 4, 0, 0], [0, 0, 2, 0], [0, 2, 1.6, 2]], F: [[2, 4, 0, 4], [0, 4, 0, 0], [0, 2, 1.6, 2]], I: [[1, 0, 1, 4]], K: [[0, 0, 0, 4], [2, 4, 0, 1.8], [0.6, 2.4, 2, 0]], M: [[0, 0, 0, 4], [0, 4, 1, 2], [1, 2, 2, 4], [2, 4, 2, 0]], N: [[0, 0, 0, 4], [0, 4, 2, 0], [2, 0, 2, 4]],
  P: [[0, 0, 0, 4], [0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0, 2]], R: [[0, 0, 0, 4], [0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0, 2], [0.8, 2, 2, 0]], S: [[2, 4, 0, 4], [0, 4, 0, 2], [0, 2, 2, 2], [2, 2, 2, 0], [2, 0, 0, 0]], T: [[0, 4, 2, 4], [1, 4, 1, 0]], U: [[0, 4, 0, 0], [0, 0, 2, 0], [2, 0, 2, 4]], V: [[0, 4, 1, 0], [1, 0, 2, 4]], X: [[0, 0, 2, 4], [0, 4, 2, 0]], Y: [[0, 4, 1, 2], [2, 4, 1, 2], [1, 2, 1, 0]],
  L: [[0, 4, 0, 0], [0, 0, 2, 0]], Z: [[0, 4, 2, 4], [2, 4, 0, 0], [0, 0, 2, 0]], O: [[0, 0, 0, 4], [0, 4, 2, 4], [2, 4, 2, 0], [2, 0, 0, 0]], 1: [[1, 0, 1, 4], [1, 4, 0.3, 3.2]], 0: [[0, 0, 0, 4], [0, 4, 2, 4], [2, 4, 2, 0], [2, 0, 0, 0]], 2: [[0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0, 2], [0, 2, 0, 0], [0, 0, 2, 0]], 9: [[2, 0, 2, 4], [2, 4, 0, 4], [0, 4, 0, 2], [0, 2, 2, 2]], ' ': [] };
// Local frame: x forward, y left, z up from the ground, origin at the centre. lod: 0 near, 1 far, 2 the simulated car.
// The body is one surface: t runs around the plan (−1 middle of the tail, 0 middle of the left side, 1 middle of the nose;
// beyond ±1 the right side), s from the lower edge (0) to the shoulder (1). The cabin is a second one. All details lie on them.
function drawCar(g, m, paint, lod = 0) {
  const far = lod === 1, hero = lod === 2, o = CAR_LOOK[Object.keys(CARS).find((k) => CARS[k] === m)], F = m.L / 2, hw = m.W / 2, mix = (a, b, t) => a + (b - a) * t, cl = (x) => Math.max(0, Math.min(1, x));
  const black = [0.055, 0.055, 0.06], trim = [0.10, 0.10, 0.11], gl = [0.05, 0.065, 0.08], alu = [0.72, 0.73, 0.75], white = [1, 0.98, 0.94], red = [0.80, 0.035, 0.03], tall = !o.boot;
  const sm = (a, b, x) => { const t = cl((x - a) / (b - a)); return t * t * (3 - 2 * t); }, seq = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => mix(a, b, i / n));
  // Curved patch over a grid of points, turned to face away from the point c.
  const patch = (G, col, kind, c = [0, 0, 0.6], skip) => {
    g.k = kind; const n = G.length, w = G[0].length;
    const N = G.map((r, i) => r.map((_, j) => { const v = cross(sub(G[Math.min(n - 1, i + 1)][j], G[Math.max(0, i - 1)][j]), sub(r[Math.min(w - 1, j + 1)], r[Math.max(0, j - 1)])), l = norm(v); return l > 1e-9 ? mul(v, 1 / l) : null; }));
    const mi = n >> 1, mj = w >> 1, f = dot(N[mi][mj] || [0, 0, 1], sub(G[mi][mj], c)) < 0;
    for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < w; j++) {
      const q = skip ? skip(i, j) : col; if (!q) continue;
      const P = [G[i][j], G[i + 1][j], G[i + 1][j + 1], G[i][j + 1]], M = [N[i][j], N[i + 1][j], N[i + 1][j + 1], N[i][j + 1]].map((v) => (v ? (f ? mul(v, -1) : v) : [0, 0, 1]));
      if (f) { P.reverse(); M.reverse(); } g.quad(...P, q, undefined, M);
    }
    g.k = KIND.plain;
  };
  const sup = (t, d, n) => { const a = Math.abs(t) * Math.PI / 2; return [d * Math.pow(Math.sin(a), 2 / n), Math.pow(Math.max(0, Math.cos(a)), 2 / n)]; };
  const flip = (t) => (t > 1 ? [2 - t, -1] : t < -1 ? [-2 - t, -1] : [t, 1]);
  const tX = (x, H, n) => Math.sign(x) * Math.asin(Math.pow(cl(Math.abs(x) / H), n / 2)) * 2 / Math.PI;
  const tY = (y, d, n) => { const t = Math.acos(Math.pow(cl(Math.abs(y)), n / 2)) * 2 / Math.PI; return d * (y < 0 ? 2 - t : t); };
  // ---- body
  const wheels = [-F + o.rr, F - o.fr], ra = o.r + 0.05, boot = o.boot || 0, B = m.belt;
  const top = curve([[-F, B - 0.05 + boot * 0.7], [-F + 0.18, B + boot], [m.xa + 0.3, B + boot * 0.9], [m.xa + 0.9, B], [m.xd - 0.3, B - 0.01], [m.xd + 0.1, B - 0.005], [mix(m.xd, F, 0.55), mix(B, o.nose, 0.30)], [F - 0.16, mix(B, o.nose, 0.86)], [F, o.nose - 0.02]]);
  const wide = curve([[-F, 0.95], [-F + 0.6, 0.985], [-0.3, 0.985], [F - 0.9, 0.995], [F, 0.95]]);
  const low = curve([[-F, o.clad ? 0.40 : 0.31], [-F + 0.45, 0.235], [F - 0.5, 0.215], [F, o.clad ? 0.31 : 0.215]]);
  const SEC = curve(o.van ? [[0, 0.93], [0.06, 0.965], [0.3, 0.995], [0.7, 1], [0.92, 0.985], [1, 0.955]] : [[0, 0.905], [0.05, 0.95], [0.22, 0.985], [0.46, 0.972], [0.64, 0.982], [0.775, 1], [0.86, 0.985], [0.95, 0.945], [1, 0.90]]);
  const tail = curve(o.van ? [[0, 0.06], [0.1, 0], [0.3, 0], [0.36, 0.03], [1, 0.05]] : [[0, 0.13], [0.08, 0.05], [0.22, 0.005], [0.42, 0], [0.47, 0.035], [0.72, 0.045], [0.84, 0.02], [0.93, 0.035], [1, 0.09]]);
  const nose = curve([[0, 0.10], [0.08, 0.035], [0.2, 0], [0.4, 0.005], [0.62, 0.015], [0.80, 0.035], [0.90, 0.065], [0.96, 0.105], [1, 0.16]]);
  const edge = (x) => { let z = low(x); for (const w of wheels) { const d = Math.abs(x - w); if (d < ra) z = Math.max(z, o.r + Math.sqrt(ra * ra - d * d)); } return z; };
  const nE = (t) => (t < 0 ? o.nr : o.nf), xT = (x) => tX(x, F, x < 0 ? o.nr : o.nf), yT = (y, d) => tY(y, d, d < 0 ? o.nr : o.nf);
  const raw = (t0, s) => {
    const [t, side] = flip(t0), [u, v] = sup(t, t < 0 ? -1 : 1, nE(t)), x = u * F, xw = t < 0 ? -wheels[0] : wheels[1], b = sm(xw + ra, F, Math.abs(x)); const zl = low(x), zt = top(x), z = mix(zl, zt, s) + (edge(x) - zl) * Math.pow(1 - s, 1.4), q = cl((z - zl) / (zt - zl)); let flare = 0;
    for (const w of wheels) flare = Math.max(flare, 0.020 * Math.exp(-(((x - w) / 0.44) ** 4)) * sm(1, 0.5, q));
    return [x - (t < 0 ? -1 : 1) * b * (t < 0 ? tail(s) : nose(s)), side * v * (hw * wide(x) * SEC(q) - 0.012 + flare), z];
  };
  const lift = (f, a, b, e, c) => { const p = f(a, b); if (!e) return p; const h = 2e-3, n = cross(sub(f(a + h, b), f(a - h, b)), sub(f(a, Math.min(1, b + h)), f(a, Math.max(0, b - h)))), l = norm(n); return l < 1e-12 ? p : add(p, mul(n, (dot(n, sub(p, c)) < 0 ? -e : e) / l)); };
  const body = (t, s, e = 0) => lift(raw, t, s, e, [0, 0, 0.5]);
  const S = far ? [0, 0.1, 0.46, 0.775, 0.93, 1] : hero ? [0, 0.02, 0.05, 0.09, 0.15, 0.22, 0.3, 0.38, 0.42, 0.445, 0.47, 0.55, 0.64, 0.7, 0.745, 0.775, 0.81, 0.86, 0.91, 0.95, 0.98, 1] : [0, 0.05, 0.2, 0.42, 0.47, 0.64, 0.775, 0.86, 0.94, 1];
  const DK = far ? [0.75, 0] : hero ? [0.985, 0.955, 0.9, 0.8, 0.68, 0.6, 0.52, 0.35, 0.17, 0] : [0.95, 0.82, 0.6, 0.3, 0], dome = (r) => 0.042 * (1 - r ** 3) + (o.van ? 0 : 0.010 * sm(0.70, 0.56, r));
  let ts = [];
  { const c = far ? 4 : hero ? 18 : 8, a = far ? 3 : hero ? 12 : 6, xs = seq(-F + 0.42, F - 0.42, far ? 6 : hero ? 48 : 20); for (const w of wheels) for (const q of seq(0, 1, 2 * a)) xs.push(w - ra * Math.cos(Math.PI * q) * 0.9999); ts = xs.map(xT); for (const d of [-1, 1]) for (const q of seq(0, 1, c)) ts.push(yT(Math.sqrt(1 - q * q) * 0.98, d)); ts.push(-1, 1); }
  ts.sort((a, b) => a - b); ts = ts.filter((t, i) => !i || norm(sub(body(t, 0.5), body(ts[i - 1], 0.5))) > (far ? 0.05 : hero ? 0.008 : 0.02));
  patch(ts.map((t) => {
    const h = S.map((s) => body(t, s)), e = h[h.length - 1], y = Math.min(1, e[1] / (0.55 * hw));
    h.push(...DK.map((r) => [e[0], e[1] * r, e[2] + dome(r) * y]));
    return [...h, ...h.slice(0, -1).reverse().map(([a, b, c]) => [a, -b, c])];
  }), paint, KIND.paint, [0, 0, 0.3], (i, j) => {
    const M = S.length + DK.length - 1, q = Math.min(j, 2 * M - 1 - j), x = body(ts[i], 1)[0], x1 = body(ts[i + 1], 1)[0];
    if (q >= S.length && x > m.xa + 0.12 && x1 < m.xd - 0.12) return null;                       // under the cabin
    g.k = q < S.length - 1 && S[q + 1] <= (o.clad ? 0.1 : 0.05) + 1e-6 ? KIND.plain : KIND.paint; return g.k === KIND.plain ? black : paint;
  });
  // Region of the body between the lower and upper edges lo(q), hi(q) (or constants), q = 0…1 along the list of t.
  const zone = (T, lo, hi, col, kind, e, n = far ? 1 : hero ? 4 : 2, f = body, c) => { const v = (h, q) => (typeof h === 'function' ? h(q) : h); patch(T.map((t, i) => { const q = i / (T.length - 1); return seq(v(lo, q), v(hi, q), n).map((s) => f(t, s, e)); }), col, kind, c); };
  const Y = (d, a, b, n) => seq(a, b, far ? Math.min(n, 4) : hero ? 2 * n : n).map((y) => yT(y, d));                  // across an end
  const W = (d, y, x, n, k) => { const a = yT(y, d), b = xT(d * x), L = seq(a, b, far ? 4 : hero ? 2 * n : n); return k < 0 ? L.map((t) => 2 * d - t) : L; };   // from an end around the corner
  const wire = (P, r, col, kind = KIND.plain) => { g.k = kind; for (let i = 0; i + 1 < P.length; i++) g.tube(P[i], P[i + 1], r, r, col, hero ? 5 : 3, false); g.k = KIND.plain; };
  // ---- nose
  const lh = o.van ? 0.80 : 0.86;
  zone(Y(1, -0.62, 0.62, 8), 0.10, (q) => 0.30 - 0.05 * Math.abs(2 * q - 1) ** 3, black, KIND.plain, 0.004);
  zone(Y(1, -0.45, 0.45, 8), (q) => 0.44 + 0.10 * Math.abs(2 * q - 1) ** 4, (q) => 0.72 - 0.02 * Math.abs(2 * q - 1) ** 4, black, KIND.plain, 0.004);
  if (!far) {
    for (const s of [0.49, 0.535, 0.58, 0.625, 0.67]) zone(Y(1, -0.42, 0.42, 6), s, s + 0.012, [0.30, 0.31, 0.32], KIND.plain, 0.010, 1);
    for (const s of [0.16, 0.21]) zone(Y(1, -0.58, 0.58, 6), s, s + 0.012, [0.17, 0.17, 0.18], KIND.plain, 0.010, 1);
    zone(Y(1, -0.46, 0.46, 8), 0.715, 0.735, alu, KIND.paint, 0.010, 1);
    const b = body(1, 0.60, 0.022); g.k = KIND.paint; g.tube(sub(b, [0.014, 0, 0]), b, 0.05, 0.045, alu, hero ? 24 : 12); g.k = KIND.plain;
  }
  for (const k of [-1, 1]) {
    zone(W(1, 0.52, F - 0.42, 7, k), (q) => 0.64 + 0.10 * q, (q) => lh - 0.07 * (1 - q) + 0.02 * q, [0.10, 0.11, 0.12], KIND.glass, 0.006);
    zone(W(1, 0.54, F - 0.36, 7, k), (q) => lh - 0.095 * (1 - q) + 0.006, (q) => lh - 0.075 * (1 - q) + 0.012, white, KIND.light, 0.012, 1);            // daytime running light
    if (!far) for (const [a, b] of [[0.58, 0.67], [0.72, 0.80]]) zone(Y(1, k * a, k * b, 2), 0.695, 0.765, [0.86, 0.90, 0.95], KIND.light, 0.012, 2);
    zone(W(1, 0.76, F - 0.16, 4, k), 0.12, (q) => 0.34 - 0.05 * q, black, KIND.plain, 0.004);
  }
  // ---- tail
  const r0 = tall ? 0.70 : 0.68, r1 = tall ? 0.92 : 0.90, tz = o.van ? 0.40 : 0;
  for (const k of [-1, 1]) zone(W(-1, 0, F - 0.36, 14, k), 0, o.clad ? 0.24 : 0.17, black, KIND.plain, 0.009);
  if (o.van) for (const k of [-1, 1]) { zone(W(-1, 0.88, F - 0.10, 8, k), tz, 0.94, [0.27, 0.02, 0.025], KIND.glass, 0.014); zone(W(-1, 0.90, F - 0.12, 8, k), 0.74, 0.92, red, KIND.light, 0.020); zone(W(-1, 0.90, F - 0.12, 8, k), 0.60, 0.72, [0.92, 0.45, 0.05], KIND.light, 0.020); }
  else for (const k of [-1, 1]) {
    zone(W(-1, o.bar ? 0.44 : 0.56, F - 0.34, 8, k), (q) => r0 + 0.05 * q, (q) => r1 - 0.045 * q, [0.27, 0.02, 0.025], KIND.glass, 0.006);
    zone(W(-1, o.bar ? 0.0 : 0.58, F - 0.30, 10, k), (q) => r1 - 0.055 - 0.03 * q, (q) => r1 - 0.025 - 0.03 * q, red, KIND.light, 0.011, 1);                // strip of light
    if (!far) { zone(W(-1, 0.60, F - 0.24, 7, k), (q) => r0 + 0.035 + 0.03 * q, (q) => r0 + 0.058 + 0.03 * q, red, KIND.light, 0.011, 1); zone(Y(-1, k * 0.50, k * 0.57, 2), r0 + 0.03, r1 - 0.085, [0.85, 0.80, 0.76], KIND.glass, 0.011, 1); }
    zone(Y(-1, k * 0.72, k * 0.92, 3), 0.215, 0.245, [0.55, 0.03, 0.03], KIND.light, 0.006, 1);
  }
  const plate = (d, s0, s1) => {
    const G = Y(d, -0.285, 0.285, 4); zone(G, s0 - 0.012, s1 + 0.012, black, KIND.plain, 0.008, 1); zone(Y(d, -0.272, 0.272, 4), s0, s1, [0.93, 0.93, 0.91], KIND.plain, 0.012, 1);
    if (!hero) return;
    zone(Y(d, -d * 0.272, -d * 0.235, 1), s0, s1, [0.05, 0.16, 0.50], KIND.plain, 0.014, 1);
    const w = 0.028, txt = 'LZ 0109'; [...txt].forEach((c, i) => { for (const [a, b, e, f] of GLYPH[c]) { const P = (u, v) => body(yT(d * (-0.20 + i * 0.062 + u * 0.019), d), mix(s0 + 0.024, s1 - 0.024, v / 4), 0.0145), p = P(a, b), q = P(e, f), n = sub(q, p), l = norm(n), y = mul([0, -n[2], n[1]], 0.0052 / l); g.quad(add(p, y), sub(p, y), sub(q, y), add(q, y), [0.06, 0.06, 0.07], undefined, [d, 0, 0]); g.quad(add(q, y), sub(q, y), sub(p, y), add(p, y), [0.06, 0.06, 0.07], undefined, [d, 0, 0]); } });
  };
  zone(Y(-1, -0.36, 0.36, 5), 0.49, 0.675, paint, KIND.paint, 0.003); plate(-1, 0.515, 0.655); plate(1, 0.325, 0.455);
  const line = (f, n) => { const P = seq(0, 1, n).map(f); wire(P, hero ? 0.0035 : 0.005, black); };                              // panel gaps
  if (!far) {
    const sX = (x, y, s0, s1) => { const t = xT(x); line((q) => { const p = body(t, mix(s0, s1, q), 0.0005); return [p[0], y * p[1], p[2]]; }, hero ? 14 : 5); };
    const doors = o.van ? [m.xd - 0.05, o.pb - 0.04, -1.0] : [m.xd - 0.02, o.pb - 0.03, o.pc + 0.02];
    for (const y of [-1, 1]) {
      for (const x of doors) sX(x, y, 0.07, 1);
      line((q) => { const p = body(xT(mix(doors[0], doors[2], q)), 0.075, 0.0005); return [p[0], y * p[1], p[2]]; }, 12);
      if (!o.van) line((q) => { const p = body(xT(mix(m.xd + 0.02, F - 0.42, q)), 0.985, 0.0005); return [p[0], y * p[1], p[2]]; }, hero ? 14 : 5);                      // bonnet
      for (const x of o.van ? [o.pb + 0.16, -0.86] : [o.pb + 0.15, o.pc + 0.20]) { const p = body(xT(x), 0.80, 0.022); g.k = KIND.paint; g.tube([p[0] - 0.10, y * p[1], p[2] + 0.004], [p[0] + 0.10, y * p[1], p[2]], 0.014, 0.014, paint, hero ? 8 : 5); g.k = KIND.plain; }
      line((q) => body(yT(y * mix(0.86, 0.80, q), -1), mix(0.45, 0.99, q), 0.0005), hero ? 12 : 5);
    }
    line((q) => body(yT(mix(-0.86, 0.86, q), -1), 0.45, 0.0005), hero ? 20 : 8); if (o.van) line((q) => body(-1, mix(0.45, 1, q), 0.0005), 4);
    for (const k of [-0.42, -0.14, 0.14, 0.42]) { const a = body(yT(k, -1), 0.02, 0.012), b = body(yT(k, -1), 0.15, 0.012); g.quad(add(a, [0, 0.008, 0]), sub(a, [0, 0.008, 0]), sub(b, [0, 0.008, 0]), add(b, [0, 0.008, 0]), trim, undefined, [-1, 0, 0]); }
    if (o.clad) for (const y of [-1, 1]) for (const w of wheels) wire(seq(0, 1, hero ? 24 : 10).map((q) => { const p = body(xT(w - ra * 1.03 * Math.cos(Math.PI * mix(0.06, 0.94, q))), 0, 0); return [p[0], y * (p[1] + 0.004), p[2]]; }), 0.028, black);
  }
  g.box(0, 0, 0.20, m.L - 0.9, m.W - 0.62, 0.32, black);                                          // underside
  // ---- cabin: f runs from the belt (0) to the edge of the roof (1)
  const zb = B - 0.03, zr = m.H - 0.085, wb = hw * (o.van ? 0.94 : 0.90), wt = hw * (o.van ? 0.80 : 0.69), nc = [o.van ? 9 : 7, o.van ? 5 : 3.8], CC = [0, 0, zb];
  const xf = (f) => mix(m.xd + 0.10, m.xc, f) + 0.07 * Math.sin(Math.PI * f), xr = (f) => mix(m.xa - (o.van ? 0 : 0.06), m.xb, f) - (o.van ? 0 : 0.05) * Math.sin(Math.PI * f);
  const X0 = (m.xa + m.xd) / 2 - 0.1, cabR = (t0, f) => { const [t, side] = flip(t0), d = t < 0 ? -1 : 1, [u, v] = sup(t, d, nc[d < 0 ? 0 : 1]), H = d < 0 ? X0 - xr(f) : xf(f) - X0; return [X0 + u * H, side * v * mix(wb, wt, 0.45 * f + 0.55 * f * f), mix(zb, zr, f)]; };
  const cab = (t, f, e = 0) => lift(cabR, t, f, e, CC), cX = (x, f) => (x < X0 ? tX(x - X0, X0 - xr(f), nc[0]) : tX(x - X0, xf(f) - X0, nc[1])), cY = (y, d) => tY(y, d, nc[d < 0 ? 0 : 1]);
  const FS = far ? [0, 0.5, 1] : hero ? seq(0, 1, 12) : seq(0, 1, 5), RF = far ? [0.88, 0.5, 0] : hero ? [0.99, 0.97, 0.94, 0.9, 0.82, 0.7, 0.5, 0.25, 0] : [0.97, 0.9, 0.7, 0.35, 0], rise = (r) => 0.085 * Math.pow(1 - Math.pow(r, 3), 0.62);
  let cs = [-1, 1]; for (const d of [-1, 1]) for (const q of seq(0, 1, far ? 4 : hero ? 18 : 8)) cs.push(cY(Math.sqrt(1 - q * q) * 0.985, d)); for (const x of seq(m.xb + 0.2, m.xc - 0.1, far ? 2 : 6)) cs.push(cX(x, 1));
  cs.sort((a, b) => a - b); cs = cs.filter((t, i) => !i || t - cs[i - 1] > 1e-4);
  patch(cs.map((t) => { const h = FS.map((f) => cab(t, f)), e = h[h.length - 1], k = Math.pow(Math.min(1, e[1] / (0.7 * wt)), 0.5); h.push(...RF.map((r) => [e[0], e[1] * r, e[2] + rise(r) * k])); return [...h, ...h.slice(0, -1).reverse().map(([a, b, c]) => [a, -b, c])]; }), paint, KIND.paint, CC);
  // Window between x = l(f) and r(f), with rounded corners.
  const pane = (l, r, f0, f1, col, kind, e, rd = 1) => {
    const L = far ? [[0, 0], [1, 0]] : [[0, 0.05], [0.03, 0.022], [0.09, 0.004], [0.2, 0], [0.5, 0], [0.8, 0], [0.92, 0.006], [0.975, 0.03], [1, 0.065]];
    for (const y of [-1, 1]) patch(L.map(([t, c]) => { const f = mix(f0, f1, t), a = l(f) + c * rd, b = r(f) - c * rd; return seq(a, Math.max(a, b), far ? 1 : hero ? 14 : 5).map((x) => { const p = cab(cX(x, f), f, e); return [p[0], y * p[1], p[2]]; }); }), col, kind, CC);
  };
  const fl = (f) => xf(f) - 0.20 - 0.05 * f, bl = o.van ? () => o.pb : (f) => xr(f) + (boot ? 0.30 : 0.16) + 0.10 * f;
  if (!far) pane((f) => bl(f) - 0.012, (f) => fl(f) + 0.012, 0.045, 0.955, hero || o.boot ? alu : black, hero || o.boot ? KIND.paint : KIND.plain, 0.006);
  pane(bl, fl, 0.06, 0.94, black, KIND.plain, 0.010);
  const quarter = !o.van && !boot && bl(0.93) < o.pc - 0.25, G = o.van ? [[() => o.pb + 0.03, (f) => fl(f) - 0.03]] : [[() => o.pb + 0.045, (f) => fl(f) - 0.03], [(f) => (quarter ? o.pc + 0.03 : bl(f) + 0.03), () => o.pb - 0.045]];
  if (quarter) G.push([(f) => bl(f) + 0.03, () => o.pc - 0.03]);
  for (const [l, r] of G) pane(l, r, 0.10, 0.905, gl, KIND.glass, 0.014, 0.6);
  const screen = (d, w, f0, f1) => {
    const ax = (h) => seq(-w - h, w + h, far ? 4 : hero ? 30 : 12).map((y) => cY(y, d)), rows = (T, a, b, r, col, k, e) => patch((far ? [0, 1] : [0, 0.04, 0.12, 0.5, 0.88, 0.96, 1]).map((q) => { const c = far ? 0 : r * Math.pow(Math.abs(2 * q - 1), 14); return T.map((_, j) => cab(cY((w + (col === black ? 0.035 : 0)) * (2 * j / (T.length - 1) - 1) * (1 - c), d), mix(a, b, q), e)); }), col, k, CC);
    rows(ax(0), f0 - 0.025, f1 + 0.025, 0.04, black, KIND.plain, 0.007); rows(ax(0), f0 + 0.012, f1 - 0.012, 0.05, gl, KIND.glass, 0.012);
  };
  screen(1, 0.86, 0.05, 0.955); if (o.van) { for (const k of [-1, 1]) zone(seq(k * 0.10, k * 0.72, 4).map((y) => cY(y, -1)), 0.30, 0.86, gl, KIND.glass, 0.006, 2, cab, CC); } else screen(-1, 0.80, boot ? 0.05 : 0.12, 0.90);
  if (!far) {
    for (const [y0, y1] of [[0.62, -0.02], [-0.02, -0.66]]) wire(seq(0, 1, 6).map((q) => cab(cY(mix(y0, y1, q), 1), 0.055 + 0.03 * q, 0.022)), 0.007, black);
    if (tall && !o.van) {
      wire(seq(0, 1, 4).map((q) => cab(cY(mix(0.02, -0.42, q), -1), 0.15 + 0.01 * q, 0.022)), 0.008, black); const rx = xr(1), n = hero ? 12 : 6;                               // rear wiper, spoiler with the third brake light
      patch([[0.16, 0.055], [0.02, 0.052], [-0.10, 0.030], [-0.135, 0.012], [-0.12, -0.012], [0.05, -0.03]].map(([a, h]) => seq(-0.90, 0.90, n).map((y) => [rx + a + 0.09 * Math.abs(y) ** 3, y * wt * 0.98, zr + h - 0.018 * y * y])), paint, KIND.paint, [rx + 0.05, 0, zr]);
      zone([0, 1], 0, 1, red, KIND.light, 0, 1, (a, b) => [rx - 0.1375 + 0.012 * b, mix(-0.17, 0.17, a), zr - 0.006 + 0.012 * b + 0.004]);
    }
    const fin = [-0.30, -0.10, 0.0].map((a) => [m.xb + 0.42 - a, 0]); if (!hero) { g.tri([fin[0][0], 0, m.H - 0.01], [fin[2][0] - 0.06, 0.012, m.H + 0.06], [fin[2][0], 0.03, m.H - 0.01], paint); g.tri([fin[2][0], -0.03, m.H - 0.01], [fin[2][0] - 0.06, -0.012, m.H + 0.06], [fin[0][0], 0, m.H - 0.01], paint); }
  }
  if (o.bars) for (const y of [-1, 1]) { const P = seq(0, 1, far ? 1 : 8).map((q) => [mix(xr(1) + 0.22, xf(1) - 0.28, q), y * wt * 0.90, zr + 0.058 + 0.034 * Math.pow(Math.sin(Math.PI * q), 0.4)]); wire(P, 0.016, hero ? alu : trim, hero ? KIND.paint : KIND.plain); }
  // ---- mirrors
  const egg = (c, r, col, kind, n) => patch(seq(-1, 1, n).map((v) => seq(0, 2, 2 * n).map((u) => { const e = Math.cos(v * Math.PI / 2); return [c[0] + r[0] * Math.sign(Math.cos(u * Math.PI)) * Math.pow(Math.abs(Math.cos(u * Math.PI)), 0.8) * e, c[1] + r[1] * Math.sin(u * Math.PI) * e, c[2] + r[2] * Math.sin(v * Math.PI / 2)]; })), col, kind, c);
  for (const y of [-1, 1]) {
    const x = m.xd - 0.30, z = B + 0.075; g.tube([x + 0.02, y * (wb - 0.03), z - 0.055], [x, y * (hw + 0.01), z - 0.035], 0.028, 0.022, black, 6, false);
    egg([x, y * (hw + 0.075), z], [0.075, 0.115, 0.070], paint, KIND.paint, far ? 3 : hero ? 12 : 6); if (!far) egg([x - 0.022, y * (hw + 0.075), z], [0.062, 0.098, 0.056], gl, KIND.glass, hero ? 10 : 5);
  }
  // ---- wheels: profiles [radius, distance outwards] turned about the axle
  const N = far ? 8 : hero ? 40 : 18, R = o.r, rim = R * (o.van ? 0.62 : 0.72), rubber = [0.085, 0.085, 0.09];
  for (const y of [-1, 1]) for (const w of wheels) {
    const y1 = hw * 0.985 - 0.035, at = (r, h, a) => [w + r * Math.cos(a), y * (y1 + h), R + r * Math.sin(a)];
    const turn = (P, col, kind = KIND.plain, c = [w, y * (y1 - 0.1), R], a1 = 2 * Math.PI) => patch(P.map(([r, h]) => seq(0, a1, N).map((a) => at(r, h, a))), col, kind, c);
    turn([[R * 0.9, -0.225], [R - 0.012, -0.215], [R, -0.195], [R, -0.030], [R - 0.012, -0.008], [R - 0.035, 0.002], [rim + 0.012, -0.004], [rim, -0.010]], rubber);
    turn([[ra + 0.01, -0.24], [ra + 0.01, -0.02]], [0.02, 0.02, 0.02], KIND.plain, [w, y * y1, 9], Math.PI);                             // wheel house
    g.k = KIND.plain; for (let i = 0; i < N; i++) { const a = 2 * Math.PI * i / N, b = 2 * Math.PI * (i + 1) / N, v = [at(rim, -0.09, a), at(rim, -0.09, b)]; g.tri([w, y * (y1 - 0.09), R], ...(y > 0 ? [v[1], v[0]] : v), far ? [0.42, 0.43, 0.45] : [0.045, 0.045, 0.05], [0, y, 0]); }
    if (far) continue;
    turn([[rim, -0.010], [rim - 0.012, -0.007], [rim - 0.022, -0.016], [rim - 0.028, -0.09]], o.wheel === 2 ? [0.5, 0.51, 0.53] : alu, KIND.paint, [w, y * (y1 - 0.3), R]);
    turn([[rim * 0.74, -0.075], [rim * 0.36, -0.075]], [0.52, 0.52, 0.53]); turn([[rim * 0.24, -0.02], [rim * 0.2, -0.010], [0.004, -0.008]], alu, KIND.paint);
    const c0 = y * 0 + (w > 0 ? Math.PI : 0); g.k = KIND.plain; for (let i = -2; i < 2; i++) { const a = c0 + i * 0.28, b = a + 0.28, v = [at(rim * 0.55, -0.060, a), at(rim * 0.86, -0.060, a), at(rim * 0.86, -0.060, b), at(rim * 0.55, -0.060, b)]; g.quad(...(y > 0 ? v.reverse() : v), hero ? [0.70, 0.10, 0.08] : [0.35, 0.35, 0.37], undefined, [0, y, 0]); }
    const sk = o.wheel === 1 ? [10, 0.034, 0.020, 0.20] : o.wheel === 2 ? [6, 0.06, 0.05, 0] : [5, 0.050, 0.040, 0];              // spokes: number, half widths at the hub and the rim, pairing
    for (let i = 0; i < sk[0]; i++) {
      const a = 2 * Math.PI * (i + (i % 2 ? -1 : 1) * sk[3]) / sk[0] + 0.3, c = Math.cos(a), s = Math.sin(a), q = (r, h, d) => [w + r * c - h * s, y * (y1 + d), R + r * s + h * c], a0 = rim * 0.15, a1 = rim - 0.018, F1 = [q(a0, -sk[1] * 0.7, -0.014), q(a1, -sk[2], -0.012), q(a1, sk[2], -0.012), q(a0, sk[1] * 0.7, -0.014)], B1 = [q(a0, -sk[1], -0.055), q(a1, -sk[2] * 1.3, -0.05), q(a1, sk[2] * 1.3, -0.05), q(a0, sk[1], -0.055)];
      const Q = (v, n) => g.quad(...(y > 0 ? v.reverse() : v), alu, undefined, n); g.k = KIND.paint; Q([...F1], [0, y, 0]); Q([F1[1], F1[0], B1[0], B1[1]].reverse().reverse(), [s * 0.7, y * 0.7, -c * 0.7]); Q([F1[3], F1[2], B1[2], B1[3]], [-s * 0.7, y * 0.7, c * 0.7]); g.k = KIND.plain;
    }
  }
}
// 1 if (x, y) is farther than r from the drive: models there get fewer triangles.
const lod = (w, x, y, r) => (w.wps && distToPath(x, y, w.wps) > r ? 1 : 0);
// Soft dark patch on the ground under an object.
function contact(g, T, x, y, yaw, L, W) {
  const c = Math.cos(yaw), s = Math.sin(yaw), P = (a, b) => { const X = x + c * a - s * b, Y = y + s * a + c * b; return [X, Y, T.h(X, Y) + 0.065]; };
  g.at(); const h = g.shade || g; h.k = KIND.blob; h.quad(P(-L / 2, -W / 2), P(L / 2, -W / 2), P(L / 2, W / 2), P(-L / 2, W / 2), [0.03, 0.03, 0.04], [-1, -1, 1, 1]);
}
// What the sensors see of a car: a body and a cabin.
function carBoxes(m, x, y, z, yaw, paint) {
  const c = Math.cos(yaw), s = Math.sin(yaw), x0 = (m.xa + m.xb) / 2, x1 = (m.xc + m.xd) / 2, mx = (x0 + x1) / 2;
  return [mkBox(x, y, z + 0.22, m.L * 0.97, m.W * 0.96, m.belt - 0.25, yaw, paint), mkBox(x + c * mx, y + s * mx, z + m.belt - 0.05, x1 - x0, m.W * 0.8, m.H - m.belt + 0.04, yaw, paint)];
}
// Parked cars of one type share one mesh (see `cars` in lidar3d.html); TINT marks the parts that take the paint of each car.
const TINT = [1, 0, 1];
function addCar(w, x, y, yaw, rng) {
  const r = rng.u(), t = r < 0.34 ? 'hatch' : r < 0.52 ? 'sedan' : r < 0.74 ? 'wagon' : r < 0.92 ? 'suv' : 'van', m = CARS[t], paint = PAINT[Math.floor(rng.u() * PAINT.length)];
  const z = w.T.h(x, y);
  w.objs.push(...carBoxes(m, x, y, z, yaw, paint).map(hidden));
  w.models.push((g) => { contact(g, w.T, x, y, yaw, m.L + 0.7, m.W + 0.7); });
  (w.cars = w.cars || []).push({ x, y, z, yaw, t, paint });
}

// ================================================================ vegetation
// Leaf cards on the surface of clumps [x, y, z, r]. The shader cuts leaves out of each card. The normals point
// away from the middle of the crown, so that the cards are shaded like one rounded volume.
function foliage(g, cl, col, rng, n, size, hull = cl) {
  let W = 0, lo = 1e9, hi = -1e9; const m = [0, 0, 0];
  for (const c of cl) { const v = c[3] ** 3; W += v; for (let i = 0; i < 3; i++) m[i] += v * c[i]; lo = Math.min(lo, c[2] - c[3]); hi = Math.max(hi, c[2] + c[3]); }
  for (let i = 0; i < 3; i++) m[i] /= W;
  const area = cl.reduce((a, c) => a + c[3] * c[3], 0), unit = (v) => mul(v, 1 / (norm(v) || 1));
  g.k = KIND.leaves;
  cl.forEach((c) => {
    const N = Math.max(4, Math.round(n * c[3] * c[3] / area)), a0 = rng.u() * 6.3;
    for (let i = 0; i < N; i++) {
      const u = 1 - 2 * (i + 0.5) / N, a = a0 + i * 2.39996 + 0.5 * rng.u(), e = Math.sqrt(1 - u * u), d = [e * Math.cos(a), e * Math.sin(a), u], p = add(c, mul(d, c[3] * (rng.u() < 0.30 ? 1.02 + 0.34 * rng.u() : 0.74 + 0.28 * rng.u())));
      // Skip cards buried in another clump.
      if (hull.some((q) => q !== c && Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 0.72 * q[3])) continue;
      const w = unit(add(d, [1.3 * (rng.u() - 0.5), 1.3 * (rng.u() - 0.5), 1.3 * (rng.u() - 0.5)])), t = unit(cross(w, Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), b = cross(w, t), ro = rng.u() * 6.3, S = size * (0.8 + 0.5 * rng.u());
      const X = mul(add(mul(t, Math.cos(ro)), mul(b, Math.sin(ro))), S), Y = mul(add(mul(t, -Math.sin(ro)), mul(b, Math.cos(ro))), S);
      const ao = (0.42 + 0.62 * (p[2] - lo) / (hi - lo)) * (0.72 + 0.28 * Math.min(1, norm(sub(p, c)) / c[3])) * (0.78 + 0.44 * rng.u()), y = 0.09 * (rng.u() - 0.35), nn = unit(add(add(unit(sub(p, m)), mul(d, 0.7)), [0, 0, 0.25]));
      g.seed = rng.u(); g.quad(sub(sub(p, X), Y), sub(add(p, X), Y), add(add(p, X), Y), add(sub(p, X), Y), [(col[0] + y) * ao, (col[1] + 0.5 * y) * ao, col[2] * ao], [-1, -1, 1, 1], nn);
    }
  });
  g.seed = 0;
}
const LEAF = [[0.30, 0.43, 0.20], [0.35, 0.47, 0.22], [0.27, 0.41, 0.22], [0.42, 0.49, 0.24]];
// The first three draws fix trunk height, crown radius and trunk radius.
function addTree(w, x, y, rng, conifers = 0) {
  (w.trees ||= []).push([x, y, 0.8]);
  const z = w.T.h(x, y), h = 2.5 + rng.u() * 2, r = 1.6 + rng.u() * 1.6, tr0 = 0.2 + rng.u() * 0.15;
  const q = makeRng(Math.floor(Math.abs(x * 7919 + y * 104729) * 10)), bark = [0.36, 0.29, 0.22];
  if (q.u() < conifers) {
    const H = 6 + 2.2 * r, R = 0.75 * r + 0.5, col = [0.17 + 0.05 * q.u(), 0.27 + 0.05 * q.u(), 0.18], tiers = [];
    for (let k = 0; k < 4; k++) tiers.push(Object.assign({ type: 'cone', cx: x, cy: y, r: R * (1 - 0.2 * k), z0: z + 1.1 + (H - 1.1) * 0.2 * k, z1: z + 1.1 + (H - 1.1) * (0.4 + 0.2 * k), hide: true }, { br: R * (1 - 0.2 * k) }));
    w.objs.push(hidden(mkCyl(x, y, 0.18, z - 0.5, z + 2, bark)), ...tiers);
    w.models.push((g) => {
      g.k = KIND.bark; g.cyl(x, y, 0.22, 0.15, z - 0.3, z + 2, bark, 7); const far = lod(w, x, y, 32);
      for (const t of tiers) {
        const tc = col.map((c) => c * (1.35 + 0.25 * q.u())), H1 = t.z1 - t.z0, N = Math.round((far ? 14 : 85) * t.r); g.k = KIND.plain; g.tube([x, y, t.z0 + 0.1], [x, y, t.z1], 0.62 * t.r, 0.02, tc.map((c) => c * 0.5), 8); g.k = KIND.leaves;
        for (let i = 0; i < N; i++) { // drooping boughs
          const f = 1 - Math.sqrt((i + 0.5) / N), a = i * 2.39996 + 0.4 * q.u(), c = Math.cos(a), s = Math.sin(a), R0 = t.r * (1 - f) * 1.02 + 0.05, zz = t.z0 + f * H1, hw = (far ? 0.42 : 0.30) * (0.8 + 0.4 * q.u()), L1 = Math.min(R0, far ? 0.9 : 0.75), ao = 0.7 + 0.5 * q.u(), rise = (0.05 + 0.55 * q.u()) * L1;
          const A = [x + c * R0, y + s * R0, zz - 0.06], B = [x + c * (R0 - L1), y + s * (R0 - L1), zz + rise];
          g.seed = q.u(); g.quad([A[0] + s * hw, A[1] - c * hw, A[2]], [A[0] - s * hw, A[1] + c * hw, A[2]], [B[0] - s * hw, B[1] + c * hw, B[2]], [B[0] + s * hw, B[1] - c * hw, B[2]], tc.map((v) => v * ao), [-1, -1, 1, 1], mul([c * 0.8, s * 0.8, 0.6], 1));
        }
      }
      g.seed = 0;
    });
    return;
  }
  // Crown: a core and clumps of uneven size in an egg-shaped, slightly lopsided hull.
  const col = LEAF[Math.floor(q.u() * LEAF.length)], up = 1.0 + 0.35 * q.u(), zc = z + h + r * (0.35 + 0.4 * up), cl = [[x, y, zc, 0.56 * r]], m = 9 + Math.floor(q.u() * 3), a0 = q.u() * 6.3, lean = [0.14 * r * (q.u() - 0.5), 0.14 * r * (q.u() - 0.5)];
  for (let k = 0; k < m; k++) {
    const u = 0.95 - 1.55 * (k + 0.5) / m, a = a0 + 2.39996 * k + 0.7 * q.u(), e = Math.sqrt(1 - u * u), s = r * (0.52 + 0.26 * q.u()) * (u > 0 ? 1 - 0.18 * u : 1), rr = r * (0.27 + 0.19 * q.u());
    cl.push([x + lean[0] * (1 + u) + s * e * Math.cos(a), y + lean[1] * (1 + u) + s * e * Math.sin(a), zc + s * u * up, rr]);
  }
  w.objs.push(hidden(mkCyl(x, y, tr0, z - 0.5, zc - 0.3 * r, bark)));
  for (const c of cl) w.objs.push(hidden(mkSph(...c, col)));
  const away = lod(w, x, y, 32), model = (g, simple) => {
    const q2 = makeRng(Math.floor(x * 31 + y * 17) >>> 0);
    const far = simple || away, dark = col.map((v) => v * (simple ? 0.36 : 0.50)), N = far ? 6 : 11;
    // A trunk that bends a little, with a flared foot, and limbs that leave it at different heights.
    const bend = (t) => [x + 0.35 * tr0 * Math.sin(2.6 * t + a0), y + 0.35 * tr0 * Math.cos(2.1 * t + a0)], TR = far ? [-0.3, 0.45, zc - z] : [-0.3, 0.12, 0.45, h * 0.4, h * 0.75, h * 1.05, zc - z], R = (e) => tr0 * (e < 0 ? 1.9 : e < 0.2 ? 1.45 : e < 0.5 ? 1.08 : 1.02 - 0.5 * e / (zc - z));
    g.k = KIND.bark; const ring = TR.map((e) => { const b = bend(e); return Array.from({ length: N + 1 }, (_, i) => { const a = i * 2 * Math.PI / N, k = R(e) * (far ? 1 : 1 + 0.10 * Math.sin(3 * (i % N) + 1.7 * a0)); return [b[0] + k * Math.cos(a), b[1] + k * Math.sin(a), z + e]; }); });
    for (let j = 0; j + 1 < TR.length; j++) for (let i = 0; i < N; i++) { const nr = (k) => { const a = k * 2 * Math.PI / N; return [Math.cos(a), Math.sin(a), 0.1]; }; g.quad(ring[j][i], ring[j][i + 1], ring[j + 1][i + 1], ring[j + 1][i], bark, [i / N, TR[j], (i + 1) / N, TR[j + 1]], [nr(i), nr(i + 1), nr(i + 1), nr(i)]); }
    if (!far) for (let i = 0; i < 5; i++) { const a = a0 + i * 1.26, c = Math.cos(a), e = Math.sin(a); g.tube([x + c * tr0 * 2.5, y + e * tr0 * 2.5, z - 0.06], [x + c * tr0 * 0.7, y + e * tr0 * 0.7, z + 0.38], tr0 * 0.16, tr0 * 0.36, bark, 6, false); }
    for (const c of cl.slice(far ? 8 : 1)) {
      const t = h * (0.70 + 0.34 * q2.u()), b = bend(t), A = [...b, z + t], C = [c[0], c[1], c[2]], M = [b[0] + 0.55 * (c[0] - b[0]), b[1] + 0.55 * (c[1] - b[1]), z + t + 0.36 * (c[2] - z - t)];
      if (far) { g.tube(A, C, tr0 * 0.4, tr0 * 0.12, bark, 4, false); continue; }
      g.tube(A, M, tr0 * 0.42, tr0 * 0.27, bark, 6, false); g.tube(M, C, tr0 * 0.27, tr0 * 0.10, bark, 5, false);
    }
    // Dark cores close the view through the middle of the crown only.
    g.k = KIND.leaf; for (const c of cl) g.blob(c[0], c[1], c[2], (far ? 0.70 : 0.48) * c[3], dark, q2, 0.12, 6, 4);
    if (far) { foliage(g, cl, col, q2, 170, 0.27 * r); return; }
    // Each clump carries smaller tufts, mostly on its outside, so that the outline breaks up.
    const tufts = [];
    for (const c of cl) for (let k = 0; k < 9; k++) {
      const e = 1 - 2 * (k + q2.u()) / 9, a = 2.39996 * k + 6.3 * q2.u(), f = Math.sqrt(Math.max(0, 1 - e * e)), d = [f * Math.cos(a), f * Math.sin(a), e], o = [c[0] + d[0] * c[3] - x, c[1] + d[1] * c[3] - y, c[2] + d[2] * c[3] - zc];
      if (Math.hypot(...o) < Math.hypot(c[0] - x, c[1] - y, c[2] - zc) - 0.45 * c[3]) continue;
      const s1 = c[3] * (0.62 + 0.42 * q2.u()), rt = c[3] * (0.28 + 0.24 * q2.u()); tufts.push([c[0] + d[0] * s1, c[1] + d[1] * s1, c[2] + d[2] * s1, rt]);
    }
    for (const c of cl) tufts.push([c[0], c[1], c[2], 0.74 * c[3]]);
    foliage(g, tufts, col, q2, 1250, 0.066 * r + 0.10, cl.map((c) => [c[0], c[1], c[2], 0.80 * c[3]]));
  };
  if (!away) model.near = [x, y];
  w.models.push(model);
}
function addBush(w, x, y, r, rng) {
  const z = w.T.h(x, y), col = LEAF[Math.floor(rng.u() * LEAF.length)], q = Math.floor(rng.u() * 1e6);
  w.objs.push(hidden(mkSph(x, y, z + 0.4 * r, r, col)));
  w.models.push((g) => { const r2 = makeRng(q), c = [x, y, z + 0.4 * r, r]; g.k = KIND.leaf; g.blob(c[0], c[1], c[2], 0.8 * r, col.map((v) => v * 0.45), r2, 0.1, 7, 5); foliage(g, [c], col, r2, lod(w, x, y, 32) ? 30 : 110, 0.22 * r + 0.08); });
}
// Closed loop with rounded corners; r: distance from the corner to where the bend starts.
function rounded(p, r) {
  const out = [], N = 10;
  p.forEach((b, i) => {
    const a = p[(i + p.length - 1) % p.length], c = p[(i + 1) % p.length], to = (q) => { const L = Math.hypot(q[0] - b[0], q[1] - b[1]), k = Math.min(r, L / 2) / L; return [b[0] + (q[0] - b[0]) * k, b[1] + (q[1] - b[1]) * k]; }, s = to(a), e = to(c);
    for (let k = 0; k <= N; k++) { const t = k / N; out.push([0, 1].map((j) => (1 - t) ** 2 * s[j] + 2 * t * (1 - t) * b[j] + t * t * e[j])); }
  });
  return out.filter((q, i) => { const n = out[(i + 1) % out.length]; return Math.hypot(q[0] - n[0], q[1] - n[1]) > 1e-3; });
}
// Flat band between the offsets o0 and o1 (left positive) along a closed loop, at height z.
function ribbon(g, p, o0, o1, z, col) {
  const n = p.length, at = p.map((b, i) => {
    const a = p[(i + n - 1) % n], c = p[(i + 1) % n], u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]], U = Math.hypot(...u), V = Math.hypot(...v), t = [u[0] / U + v[0] / V, u[1] / U + v[1] / V], L = Math.hypot(...t);
    return (o) => [b[0] - t[1] / L * o * 2 / L, b[1] + t[0] / L * o * 2 / L, z];
  });
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; g.quad(at[i](o0), at[j](o0), at[j](o1), at[i](o1), col, null, [0, 0, 1]); }
}
function addRock(w, x, y, r, rng) {
  const z = w.T.h(x, y) - 0.3 * r, c = 0.9 + 0.2 * rng.u(); rng = makeRng(Math.floor(Math.abs(x * 911 + y * 313)));
  w.objs.push(hidden(mkSph(x, y, z, r, COL.rock)));
  // A sphere cut by random planes and roughened: a boulder with faces. The LiDAR sees the sphere.
  w.models.push((g) => {
    g.k = KIND.rock; const cut = [], NA = 18, NE = 11, ph = [rng.u() * 6, rng.u() * 6, rng.u() * 6], col = [0.56, 0.54, 0.50].map((v) => v * c);
    for (let k = 0; k < 11; k++) { const a = rng.u() * 6.283, e = rng.u() * 1.5 - 0.1; cut.push([Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e), 0.80 + 0.16 * rng.u()]); }
    const at = (i, j) => { const a = 2 * Math.PI * (i % NA) / NA + 0.17 * (j & 1), e = -0.35 + (Math.PI / 2 + 0.35) * j / NE, d = [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)]; let s = 1.06; for (const q of cut) { const t = dot(d, q); if (t > 0.1) s = Math.min(s, q[3] / t); }
      s *= 1 + 0.025 * (Math.sin(9 * d[0] + ph[0]) + Math.sin(11 * d[1] + ph[1]) + Math.sin(13 * d[2] + ph[2])); return [x + r * s * d[0], y + r * s * d[1], z + r * s * d[2]]; };
    const G = []; for (let j = 0; j <= NE; j++) { G.push([]); for (let i = 0; i <= NA; i++) G[j].push(at(i, j)); }
    for (let j = 0; j < NE; j++) for (let i = 0; i < NA; i++) for (const [p, q, s] of [[G[j][i], G[j][i + 1], G[j + 1][i + 1]], [G[j][i], G[j + 1][i + 1], G[j + 1][i]]]) { const n = cross(sub(q, p), sub(s, p)), l = norm(n); if (l > 1e-9) g.tri(p, q, s, col, mul(n, 1 / l)); }
    g.k = KIND.plain;
  });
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
// The lamps are dark; traffic.js draws the lit one.
const LAMPS = [[0.95, 0.12, 0.08], [0.95, 0.65, 0.10], [0.15, 0.85, 0.40]];
function drawLamp(g, k) { g.k = KIND.light; g.tube([-0.262, 0, 3.12 - 0.27 * k], [-0.285, 0, 3.12 - 0.27 * k], 0.1, 0.1, LAMPS[k], 12); }
function addSignal(w, x, y, yaw) {
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw);
  w.objs.push(hidden(mkCyl(x, y, 0.07, z - 0.2, z + 3.4, METAL)), hidden(mkBox(x - c * 0.16, y - s * 0.16, z + 2.4, 0.22, 0.3, 0.9, yaw, METAL)));
  w.models.push((g) => {
    g.k = KIND.plain; g.at(x, y, z, yaw); g.cyl(0, 0, 0.07, 0.07, 0, 3.4, [0.5, 0.52, 0.53], 8); g.box(-0.16, 0, 2.4, 0.2, 0.3, 0.9, [0.08, 0.10, 0.09]);
    for (let k = 0; k < 3; k++) { g.k = KIND.light; g.tube([-0.26, 0, 3.12 - 0.27 * k], [-0.275, 0, 3.12 - 0.27 * k], 0.1, 0.1, LAMPS[k].map((v) => v * 0.22), 12); g.k = KIND.plain; g.box(-0.33, 0, 3.22 - 0.27 * k, 0.14, 0.22, 0.02, [0.08, 0.10, 0.09]); }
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
    g.k = KIND.leaf; for (const e of [-0.4, 0.4]) { const c = LEAF[Math.floor(r.u() * 4)]; g.k = KIND.leaf; g.blob(e, 0, 0.68, 0.27, c.map((v) => v * 0.5), r, 0.12, 7, 5); foliage(g, [[e, 0, 0.68, 0.33]], c, r, 34, 0.14); }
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

// ================================================================ city models
const BUS_PAINT = [[0.80, 0.62, 0.10], [0.72, 0.12, 0.12], [0.16, 0.36, 0.58]];
function drawBus(g, col) {
  const W = 2.5, dark = [0.05, 0.05, 0.055], gl = [0.13, 0.15, 0.17], grey = [0.30, 0.31, 0.33], AX = [-3.4, 3.1], R = 0.48, ra = 0.60, sup = (a) => [Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.16), Math.pow(Math.abs(Math.sin(a)), 0.16)];
  // Plan with rounded corners, section with a rounded edge to the roof; the lower edge follows the wheel arches.
  const sec = [[0, 0.975], [0.45, 1], [0.85, 1], [2.0, 0.995], [2.36, 0.965], [2.55, 0.90], [2.68, 0.78], [2.75, 0.5], [2.77, 0]], xs = [-1, 1];
  for (let i = 1; i < 10; i++) xs.push(Math.cos(i * Math.PI / 10 * 0.11) * 1, -Math.cos(i * Math.PI / 10 * 0.11)); for (let i = -9; i <= 9; i++) xs.push(i * 0.1); for (const a of AX) for (let i = 0; i <= 8; i++) xs.push((a - ra * Math.cos(Math.PI * i / 8) * 0.999) / 5.8);
  const X = [...new Set(xs)].sort((a, b) => a - b), half = (u) => Math.pow(1 - Math.pow(Math.abs(u), 50), 1 / 2.8);
  const low = (x) => { let z = 0.30; for (const a of AX) { const d = Math.abs(x - a); if (d < ra) z = Math.max(z, R + Math.sqrt(ra * ra - d * d)); } return z; };
  const P = (u, h, k, y, e = 0) => { const x = 5.8 * u, z0 = low(x); return [x * (1 - 0.012 * Math.max(0, (h - 0.7) / 2)), y * (half(u) * k * W / 2 + e), h < 1 ? z0 + (1.3 - z0) * h : 0.3 + h]; };
  const S = [[0, 0.98], [0.3, 1], [0.7, 1], [1, 1], ...sec.slice(3)];
  for (const y of [-1, 1]) { g.k = KIND.paint; g.sheet(X.map((u) => S.map(([h, k]) => P(u, h, k, y))), col, y > 0 ? -1 : 1); }
  const skin = (x0, x1, z0, z1, y, c, kind, e) => { g.k = kind; const n = Math.max(1, Math.ceil((x1 - x0) / 0.35)); g.sheet(Array.from({ length: n + 1 }, (_, i) => { const x = x0 + (x1 - x0) * i / n; return [z0, z1].map((z) => [x, y * (W / 2 * half(x / 5.8) + e), z]); }), c, y > 0 ? -1 : 1); };
  const face = (d, y0, y1, z0, z1, c, kind, e) => { g.k = kind; const Y = [y0, (y0 + y1) / 2, y1]; g.sheet(Y.map((y) => [z0, z1].map((z) => [d * (5.8 * (1 - 0.012 * Math.max(0, (z - 1) / 2)) + 0.012 + e) - d * 0.05 * (y / 1.25) ** 4, y, z])), c, d); };
  for (const y of [-1, 1]) {
    skin(-5.2, 5.2, 1.22, 2.62, y, dark, KIND.plain, 0.004);
    for (let i = 0; i < 7; i++) { const a = -5.13 + i * 1.47; skin(a, a + 1.42, 1.28, 2.40, y, gl, KIND.glass, 0.010); skin(a + 0.1, a + 1.32, 2.10, 2.112, y, grey, KIND.plain, 0.014); }
    skin(-5.55, 5.55, 0.98, 1.03, y, [0.86, 0.86, 0.84], KIND.plain, 0.006); for (const x of [-4.6, -1.9, 0.6, 2.0, 4.2]) skin(x, x + 0.012, 0.36, 1.2, y, dark, KIND.plain, 0.006);
  }
  for (const [a, b] of [[3.85, 5.15], [-0.65, 0.75]]) { skin(a, b, 0.36, 2.44, -1, dark, KIND.plain, 0.012); const c = (a + b) / 2; for (const [p, q] of [[a + 0.05, c - 0.02], [c + 0.02, b - 0.05]]) skin(p, q, 0.44, 2.38, -1, gl, KIND.glass, 0.018); }  // doors on the kerb side
  face(1, -1.17, 1.17, 1.0, 2.9, dark, KIND.plain, 0.004); face(1, -1.12, 1.12, 1.06, 2.50, gl, KIND.glass, 0.012); face(1, -0.85, 0.85, 2.58, 2.82, [0.95, 0.55, 0.10], KIND.light, 0.014);
  for (let i = 0; i < 9; i++) face(1, -0.72 + i * 0.16, -0.62 + i * 0.16, 2.63, 2.77, [0.12, 0.09, 0.06], KIND.plain, 0.02);
  face(-1, -1.1, 1.1, 1.75, 2.75, dark, KIND.plain, 0.004); face(-1, -1.05, 1.05, 1.80, 2.45, gl, KIND.glass, 0.012); face(-1, -0.4, 0.4, 2.53, 2.70, [0.95, 0.55, 0.10], KIND.light, 0.012);
  face(-1, -0.95, 0.95, 0.80, 1.62, col.map((c) => c * 0.75), KIND.paint, 0.006); for (let i = 0; i < 9; i++) face(-1, -0.6, 0.6, 0.90 + i * 0.075, 0.93 + i * 0.075, dark, KIND.plain, 0.012);
  for (const d of [-1, 1]) { face(d, -1.12, 1.12, 0.32, 0.50, dark, KIND.plain, 0.012); face(d, -0.27, 0.27, 0.54, 0.65, [0.93, 0.93, 0.91], KIND.plain, 0.016); }
  for (const y of [-1, 1]) {
    face(1, Math.min(y * 0.62, y * 1.12), Math.max(y * 0.62, y * 1.12), 0.60, 0.80, [0.10, 0.11, 0.12], KIND.glass, 0.008); for (const c of [0.74, 0.96]) face(1, y * c - 0.06, y * c + 0.06, 0.64, 0.76, [1, 0.98, 0.94], KIND.light, 0.016);
    for (const [z, c] of [[0.75, [0.80, 0.035, 0.03]], [0.97, [0.92, 0.45, 0.05]], [1.19, [0.80, 0.035, 0.03]]]) face(-1, y * 1.06 - 0.055, y * 1.06 + 0.055, z, z + 0.17, c, KIND.light, 0.012);
    g.k = KIND.plain; g.tube([5.72, y * 1.15, 2.45], [6.02, y * 1.36, 2.30], 0.022, 0.022, dark, 6, false); g.box(6.02, y * 1.38, 1.92, 0.10, 0.20, 0.40, dark);
    for (const x of AX) {
      const o = y * (W / 2 - 0.02); g.tube([x, o - y * 0.32, R], [x, o - y * 0.02, R], R, R, [0.07, 0.07, 0.075], 28); g.tube([x, o - y * 0.02, R], [x, o, R], R, R - 0.03, [0.07, 0.07, 0.075], 28); g.k = KIND.paint; g.tube([x, o - y * 0.03, R], [x, o + y * 0.006, R], 0.30, 0.285, [0.60, 0.61, 0.63], 24); g.k = KIND.plain; g.tube([x, o, R], [x, o + y * 0.05, R], 0.12, 0.09, [0.42, 0.43, 0.45], 14);
      for (let i = 0; i < 10; i++) { const t = i * Math.PI / 5; g.tube([x + 0.2 * Math.cos(t), o, R + 0.2 * Math.sin(t)], [x + 0.2 * Math.cos(t), o + y * 0.012, R + 0.2 * Math.sin(t)], 0.022, 0.022, dark, 6); }
    }
  }
  g.k = KIND.plain; g.box(0, 0, 0.26, 10.4, 1.7, 0.3, dark); g.k = KIND.plaster; g.box(-1.5, 0, 3.03, 3.2, 1.7, 0.20, [0.82, 0.83, 0.84]); g.box(2.4, 0, 3.03, 1.6, 1.4, 0.14, [0.70, 0.71, 0.72]); g.k = KIND.plain;
}
function addBus(w, x, y, yaw, rng) {
  const z = w.T.h(x, y), L = 11.6, W = 2.5, H = 3.05, col = BUS_PAINT[Math.floor(rng.u() * 3)];
  w.objs.push(hidden(mkBox(x, y, z + 0.3, L, W, H - 0.3, yaw, col)));
  w.models.push((g) => {
    contact(g, w.T, x, y, yaw, L + 0.9, W + 0.9); g.at(x, y, z, yaw);
    drawBus(g, col); g.at();
  });
}
// Bus shelter; the open side faces −y in its own frame.
function addShelter(w, x, y, yaw) {
  const z = w.T.h(x, y), c = Math.cos(yaw), s = Math.sin(yaw), at = (a, b) => [x + c * a - s * b, y + s * a + c * b];
  w.objs.push(hidden(mkBox(...at(0, 0.65), z, 4.2, 0.08, 2.3, yaw, METAL)), hidden(mkBox(...at(2.05, 0), z, 0.1, 1.3, 2.3, yaw, METAL)), hidden(mkBox(x, y, z + 2.35, 4.5, 1.7, 0.1, yaw, METAL)));
  w.models.push((g) => {
    g.at(x, y, z, yaw); g.k = KIND.plain; for (const a of [-2.08, 0, 2.08]) g.box(a, 0.65, 0, 0.07, 0.07, 2.35, METAL); g.box(0, 0, 2.35, 4.5, 1.7, 0.1, METAL, [0.55, 0.57, 0.58]); g.box(0, 0.35, 0.42, 3.2, 0.36, 0.05, WOOD); for (const a of [-1.3, 1.3]) g.box(a, 0.35, 0, 0.06, 0.3, 0.42, METAL);
    g.k = KIND.glass; for (const a of [-1.04, 1.04]) g.box(a, 0.65, 0.25, 1.96, 0.02, 1.95, [0.45, 0.55, 0.58]);
    g.k = KIND.light; g.box(2.05, 0, 0.35, 0.12, 1.2, 1.75, [0.88, 0.80, 0.62]); g.k = KIND.plain; for (const e of [-1, 1]) { g.box(2.05 + e * 0.065, 0.1, 0.55, 0.012, 0.75, 0.8, [0.20, 0.42, 0.52]); g.box(2.05 + e * 0.065, -0.05, 1.45, 0.012, 0.9, 0.35, [0.82, 0.30, 0.22]); }
    g.at();
  });
}
const SKIN = [[0.87, 0.68, 0.56], [0.72, 0.52, 0.40], [0.50, 0.34, 0.25], [0.93, 0.77, 0.66]];
// A person of 1.75 m at the origin, facing +x: standing, or at phase ph of a stride.
function drawPerson(g, r, ph) {
  const st = 0.10 + 0.16 * r.u(), skin = SKIN[Math.floor(r.u() * 4)], hair = [[0.12, 0.09, 0.07], [0.35, 0.22, 0.12], [0.62, 0.48, 0.28], [0.5, 0.5, 0.5]][Math.floor(r.u() * 4)];
  const top = [[0.75, 0.20, 0.18], [0.18, 0.30, 0.50], [0.85, 0.82, 0.76], [0.25, 0.42, 0.32], [0.80, 0.58, 0.20], [0.22, 0.22, 0.25], [0.52, 0.32, 0.45]][Math.floor(r.u() * 7)], leg = [[0.16, 0.20, 0.30], [0.20, 0.20, 0.22], [0.55, 0.48, 0.38]][Math.floor(r.u() * 3)];
  g.k = KIND.plain;
  for (const s of [-1, 1]) {
    let fx = s * st, fz = 0, kx = 0.02 * s, ex = -s * 0.10;
    if (ph !== undefined) { const a = ph + (s > 0 ? Math.PI : 0); fx = 0.33 * Math.sin(a); fz = 0.13 * Math.max(0, Math.cos(a)); kx = 0.5 * fx + 0.05 + 0.9 * fz; ex = -0.7 * fx; }
    g.tube([fx, s * 0.09, fz + 0.08], [kx, s * 0.09, 0.48], 0.055, 0.07, leg, 10, false); g.tube([kx, s * 0.09, 0.48], [0, s * 0.08, 0.88], 0.07, 0.09, leg, 10, false); g.tube([fx - 0.05, s * 0.09, fz + 0.045], [fx + 0.15, s * 0.09, fz + 0.035], 0.048, 0.036, [0.12, 0.1, 0.09], 9); g.box(fx + 0.045, s * 0.09, fz, 0.25, 0.085, 0.022, [0.75, 0.74, 0.70]);
    g.tube([0, s * 0.21, 1.40], [ex, s * 0.25, 1.12], 0.05, 0.045, top, 9, false); g.tube([ex, s * 0.25, 1.12], [ex + 0.12, s * 0.23, 0.90], 0.042, 0.035, top, 9, false); g.blob(ex + 0.14, s * 0.23, 0.87, 0.045, skin, r, 0, 9, 6);
  }
  g.sheet([[0.84, 0.13, 0.17], [1.0, 0.115, 0.155], [1.2, 0.13, 0.19], [1.38, 0.12, 0.215], [1.46, 0.07, 0.14], [1.5, 0.05, 0.06]].map(([h, a, b]) => Array.from({ length: 17 }, (_, i) => [a * Math.cos(i * Math.PI / 8), b * Math.sin(i * Math.PI / 8), h])), top, -1);
  g.tube([0, 0, 1.48], [0.01, 0, 1.58], 0.05, 0.05, skin, 10); g.blob(0.015, 0, 1.65, 0.105, skin, r, 0, 12, 9); g.blob(-0.012, 0, 1.68, 0.112, hair, r, 0.05, 12, 9);
  if (r.u() < 0.35) g.box(-0.18, 0, 1.08, 0.13, 0.28, 0.36, [0.3 * r.u() + 0.1, 0.25, 0.3]);
}
function addPerson(w, x, y, yaw, rng) {
  const z = w.T.h(x, y), H = 1.58 + 0.28 * rng.u(), q = Math.floor(rng.u() * 1e6);
  w.objs.push(hidden(mkCyl(x, y, 0.21, z, z + H, METAL)));
  w.models.push((g) => { contact(g, w.T, x, y, yaw, 0.9, 0.8); g.at(x, y, z, yaw, H / 1.75); drawPerson(g, makeRng(q)); g.at(); });
}
function addBikes(w, x, y, yaw, n, rng) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  for (let k = 0; k < n; k++) {
    const a = (k - (n - 1) / 2) * 0.75, X = x + c * a, Y = y + s * a, z = w.T.h(X, Y), col = PAINT[Math.floor(rng.u() * PAINT.length)], ya = yaw + Math.PI / 2 + 0.1 * (rng.u() - 0.5);
    w.objs.push(hidden(mkBox(X, Y, z + 0.05, 1.7, 0.08, 0.85, ya, col)));
    w.models.push((g) => {
      g.at(X, Y, z, ya); g.k = KIND.plain; const T = (p, q, r = 0.018, cc = col) => g.tube([p[0], 0, p[1]], [q[0], 0, q[1]], r, r, cc, 4, false), B = [-0.52, 0.34], F = [0.54, 0.34], P = [-0.08, 0.30], S0 = [-0.2, 0.80], H0 = [0.38, 0.82];
      for (const [e] of [B, F]) for (let i = 0; i < 14; i++) { const t = i * Math.PI / 7, u = t + Math.PI / 7, P2 = (a, r) => [e + r * Math.cos(a), 0, 0.34 + r * Math.sin(a)]; g.quad(P2(t, 0.31), P2(u, 0.31), P2(u, 0.345), P2(t, 0.345), [0.08, 0.08, 0.09]); if (i < 7) g.quad(P2(t, 0.31), P2(t + 0.012, 0.31), P2(t + Math.PI, 0.31), P2(t + Math.PI - 0.012, 0.31), [0.7, 0.7, 0.72]); }
      T(B, P); T(P, S0); T(B, S0, 0.012); T(P, H0); T(S0, H0); T(F, [0.36, 0.95]); g.box(-0.22, 0, 0.88, 0.24, 0.13, 0.06, [0.1, 0.09, 0.08]); g.tube([0.36, -0.26, 0.98], [0.36, 0.26, 0.98], 0.014, 0.014, METAL, 5); g.at();
    });
  }
}
function addFountain(w, x, y) {
  const z = w.T.h(x, y), st = [0.70, 0.68, 0.63];
  w.objs.push(hidden(mkCyl(x, y, 4.2, z - 0.5, z + 0.55, st)), hidden(mkCyl(x, y, 0.35, z, z + 2.3, st)), hidden(mkCyl(x, y, 1.3, z + 1.55, z + 1.75, st)));
  w.models.push((g) => {
    g.k = KIND.plaster; g.cyl(x, y, 4.2, 4.2, z - 0.5, z + 0.5, st, 32); g.cyl(x, y, 4.3, 4.3, z + 0.45, z + 0.58, st.map((c) => c * 1.1), 32); g.k = KIND.water; g.cyl(x, y, 3.85, 3.85, z + 0.4, z + 0.6, [0.20, 0.38, 0.44], 32);
    g.k = KIND.plaster; g.cyl(x, y, 0.5, 0.28, z + 0.4, z + 1.55, st, 14); g.cyl(x, y, 0.5, 1.3, z + 1.5, z + 1.75, st, 24); g.cyl(x, y, 0.22, 0.16, z + 1.75, z + 2.3, st, 12); g.k = KIND.water; g.cyl(x, y, 1.18, 1.18, z + 1.7, z + 1.77, [0.24, 0.42, 0.48], 24);
    g.k = KIND.light; for (let i = 0; i < 14; i++) { const a = i * Math.PI / 7, c = Math.cos(a), s = Math.sin(a); g.tube([x + 1.3 * c, y + 1.3 * s, z + 1.7], [x + 1.62 * c, y + 1.62 * s, z + 0.6], 0.015, 0.03, [0.80, 0.88, 0.92], 4, false); }
  });
}
// Church: nave along local x with a west tower.
function addChurch(w, cx, cy, yaw, rng) {
  const c = Math.cos(yaw), s = Math.sin(yaw), R = (l) => l.map(([a, b]) => [cx + c * a - s * b, cy + s * a + c * b]), z = w.T.h(cx, cy), st = [0.74, 0.66, 0.54], tone = { col: st, low: 3, near: false, kind: KIND.plaster };
  addBuilding(w, R([[-11, -7], [17, -7], [17, 7], [-11, 7]]), z, 10.5, rng, { ...tone, pitch: true });
  addBuilding(w, R([[-18, -3.8], [-10.4, -3.8], [-10.4, 3.8], [-18, 3.8]]), z, 25, rng, { ...tone, pitch: false });
  const t = R([[-18.3, -4.1], [-10.1, -4.1], [-10.1, 4.1], [-18.3, 4.1]]).map((p) => [...p, z + 25.4]), [ax, ay] = R([[-14.2, 0]])[0], top = [ax, ay, z + 44];
  for (let i = 0; i < 4; i++) w.objs.push(mkTri(t[i], t[(i + 1) % 4], top));
  w.models.push((g) => {
    g.k = KIND.tiles; for (let i = 0; i < 4; i++) g.tri(t[i], t[(i + 1) % 4], top, [0.28, 0.40, 0.36], null, [0, 0], [8, 0], [4, 19]);
    g.k = KIND.plain; g.tube(top, add(top, [0, 0, 2]), 0.06, 0.06, [0.78, 0.62, 0.22], 6); g.at(cx, cy, z, yaw);
    const win = (x, y, w2, z0, h, ny) => {
      const q = [], n = [0, ny, 0]; for (let i = 0; i <= 8; i++) { const a = Math.PI * i / 8; q.push([x + w2 * Math.cos(a) * ny * -1, y, z0 + h + w2 * 1.35 * Math.sin(a)]); }
      for (const [e, col, k, d] of [[1.22, [0.86, 0.80, 0.68], KIND.plain, 0.03], [1, [0.14, 0.18, 0.24], KIND.glass, 0.06]]) { g.k = k; const o = [x, y + ny * d, z0 + h], P = q.map((p) => [x + (p[0] - x) * e, y + ny * d, z0 + h + (p[2] - z0 - h) * e]); for (let i = 0; i < 8; i++) g.tri(o, P[i], P[i + 1], col, n); const l = [x - w2 * e, y + ny * d], r = [x + w2 * e, y + ny * d]; g.quad([...l, z0 - (e - 1)], [...r, z0 - (e - 1)], [...r, z0 + h], [...l, z0 + h], col, null, n); }
      g.k = KIND.plain; g.box(x, y + ny * 0.07, z0, 0.07, 0.04, h + w2, [0.8, 0.75, 0.64]);
    };
    for (const e of [-1, 1]) { for (let i = 0; i < 6; i++) { const x = -7.6 + i * 4.4; win(x, e * 7, 0.85, 2.4, 4.2, e); g.k = KIND.plaster; g.box(x + 2.2, e * 7.45, -2, 0.8, 1.0, 9.8, st.map((v) => v * 0.93)); } win(-14.2, e * 3.8, 0.9, 18, 3, e); win(-14.2, e * 3.8, 0.6, 9, 2.4, e); }
    g.k = KIND.plain; g.box(-18.08, 0, 0, 0.2, 2.6, 3.8, [0.86, 0.80, 0.68]); g.box(-18.14, 0, 0, 0.2, 2.0, 3.4, [0.32, 0.20, 0.13]); g.k = KIND.light; g.tube([-18.02, 0, 15.5], [-18.12, 0, 15.5], 1.35, 1.35, [0.92, 0.90, 0.82], 24); g.k = KIND.plain; g.box(-18.16, 0, 15.5, 0.05, 0.1, 1.0, METAL); g.box(-18.16, 0.35, 15.45, 0.05, 0.75, 0.1, METAL);
    g.at();
  });
}

// A city of 80 m blocks on the terrain T. Streets run along x and y through `streets`; the drive follows w.wps.
// From the street centre line: carriageway to 5 m, parking bays to 7 m, pavement to 11 m, then the buildings.
function buildCity(w, streets, rng) {
  const T = w.T, lots = [], LINE = 11, D = 13, first = streets[0], n = streets.length - 1;
  const lot = (P, h, shared, o) => { const cx = (P[0][0] + P[2][0]) / 2, cy = (P[0][1] + P[2][1]) / 2, d = Math.min(...P.map(([x, y]) => distToPath(x, y, w.wps))); addBuilding(w, P, T.h(cx, cy), h, rng, { low: 3.5, shared, near: d < 45, ...o }); lots.push(P); };
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const split = (a, b) => { const k = Math.max(1, Math.round((b - a) / (11 + 6 * rng.u()))), q = [a]; for (let i = 1; i < k; i++) q.push(a + (b - a) * (i + 0.3 * (rng.u() - 0.5)) / k); return [...q, b]; };
  const floor = () => 3.3 * (4 + Math.floor(rng.u() * 3)), taken = [], parks = [];
  for (let bi = 0; bi < n; bi++) for (let bj = 0; bj < n; bj++) {
    const a = streets[bi] + LINE, b = streets[bi + 1] - LINE, c = streets[bj] + LINE, d = streets[bj + 1] - LINE, id = `${bi},${bj}`;
    if (id === '1,2' || id === '2,0') { parks.push([a, c, b, d, id]); continue; }
    if (id === '2,2') { parks.push([a, c, b, d, 'church']); addChurch(w, (a + b) / 2 - 1, (c + d) / 2, 0, rng); lots.push(rect((a + b) / 2 - 20, (c + d) / 2 - 8, (a + b) / 2 + 17, (c + d) / 2 + 8)); continue; }
    if (id === '3,0' || id === '3,2') { // offices: two slabs and a low hall
      const g1 = [0.40, 0.50, 0.56], g2 = [0.52, 0.52, 0.50];
      lot(rect(a, c, a + 20, d), 3.6 * (8 + Math.floor(rng.u() * 4)), [], { kind: KIND.curtain, col: g1, pitch: false }); lot(rect(a + 20, c, b, c + 17), 3.6 * 5, [false, false, false, true], { kind: KIND.curtain, col: g2, pitch: false }); lot(rect(b - 18, d - 22, b, d), 3.6 * (6 + Math.floor(rng.u() * 6)), [], { kind: KIND.curtain, col: g1, pitch: false });
      parks.push([a + 20, c + 17, b, d, 'court']); continue;
    }
    // Perimeter block: corner houses with flat roofs, rows between them, trees in the court.
    const cor = (x, y, sh) => lot(rect(x, y, x + D, y + D), floor() + 3.3, sh, { pitch: false, seed: 0.72 + 0.27 * rng.u() });
    cor(a, c, [false, true, true, false]); cor(b - D, c, [false, false, true, true]); cor(b - D, d - D, [true, false, false, true]); cor(a, d - D, [true, true, false, false]);
    const xs = split(a + D, b - D), ys = split(c + D, d - D);
    for (let i = 0; i + 1 < xs.length; i++) { lot(rect(xs[i], c, xs[i + 1], c + D), floor(), [false, true, false, true], { pitch: true }); lot(rect(xs[i], d - D, xs[i + 1], d), floor(), [false, true, false, true], { pitch: true }); }
    for (let i = 0; i + 1 < ys.length; i++) { lot(rect(a, ys[i], a + D, ys[i + 1]), floor(), [true, false, true, false], { pitch: true }); lot(rect(b - D, ys[i], b, ys[i + 1]), floor(), [true, false, true, false], { pitch: true }); }
    for (let k = 0; k < 4; k++) addTree(w, a + D + 6 + rng.u() * (b - a - 2 * D - 12), c + D + 6 + rng.u() * (d - c - 2 * D - 12), rng);
  }
  const clear = (x, y, r) => distToPath(x, y, w.loop) > 3.4 + r && !taken.some(([p, q, e]) => Math.hypot(p - x, q - y) < e + r);
  const put = (x, y, r, f) => { if (clear(x, y, r)) { f(); taken.push([x, y, r]); } };
  // Streets: bays with parked cars between trees, lamps, and life on the pavement.
  const far = (x, y) => distToPath(x, y, w.wps) > 48;
  for (const cs of streets) for (let k = 0; k < n; k++) for (const hz of [true, false]) for (const side of [-1, 1]) {
    const s0 = streets[k], pt = (s, o) => (hz ? [s0 + s, cs + side * o] : [cs + side * o, s0 + s]), along = hz ? 0 : Math.PI / 2, wall = hz ? (side > 0 ? 0 : Math.PI) : (side > 0 ? -Math.PI / 2 : Math.PI / 2), out = hz ? side * Math.PI / 2 : side > 0 ? 0 : Math.PI;
    if (far(...pt(40, 6)) || (pt(40, 9)[0] < first || pt(40, 9)[1] < first) || Math.max(...pt(40, 9)) > streets[n]) continue;
    const stop = rng.u() < 0.16;
    if (stop) { const [x, y] = pt(33, 6.45); put(x, y, 1.3, () => { addBus(w, x, y, along + ((hz ? side < 0 : side > 0) ? 0 : Math.PI), rng); for (const e of [-4, -2, 2, 4]) { const [p, q] = pt(33 + e, 6.45); taken.push([p, q, 1.3]); } }); const [p, q] = pt(33, 9.1); put(p, q, 0.9, () => { addShelter(w, p, q, wall); for (const e of [-1.6, 1.6]) { const [a, b] = pt(33 + e, 9.1); taken.push([a, b, 0.9]); } }); }
    for (let s = 20; s <= 61; s += 5.85) if (rng.u() < 0.80) { const [x, y] = pt(s + 0.4 * (rng.u() - 0.5), 6.05); if (taken.some(([p, q, e]) => e > 1.2 && Math.hypot(p - x, q - y) < 4)) continue; put(x, y, 1.0, () => { addCar(w, x, y, along + ((hz ? side < 0 : side > 0) ? 0 : Math.PI) + 0.03 * (rng.u() - 0.5), rng); taken.push([x, y, 1]); }); }
    for (let s = 14; s <= 68; s += 13.5) { const [x, y] = pt(s, 7.7); put(x, y, 0.4, () => { if (Math.round((s - 14) / 13.5) % 2) addLamp(w, x, y, out + Math.PI, 6.6); else addTree(w, x, y, rng); }); }
    for (let s = 15; s < 67; s += 4.5) {
      const q = rng.u(), [x, y] = pt(s, 8.5);
      if (q < 0.10) put(x, y, 0.8, () => { addBench(w, x, y, wall + Math.PI); });
      else if (q < 0.15) put(x, y, 0.3, () => addBin(w, x, y));
      else if (q < 0.24) put(...pt(s, 8.8), 1.5, () => addCafe(w, ...pt(s, 8.8), rng));
      else if (q < 0.32) put(x, y, 1.1, () => addBikes(w, x, y, along, 2 + Math.floor(rng.u() * 3), rng));
      else if (q < 0.38) put(x, y, 0.8, () => addPlanter(w, x, y, along, rng));
      else if (q < 0.40) put(x, y, 0.8, () => addColumn(w, x, y, rng));
      const [a, b] = pt(s + 2 * rng.u(), 8.4 + 1.3 * rng.u()); if (rng.u() < 0.25) put(a, b, 0.35, () => addPerson(w, a, b, along + (rng.u() < 0.5 ? 0 : Math.PI) + 0.5 * (rng.u() - 0.5), rng));
    }
  }
  // Signals stand at the stop lines, on the right of the traffic they face.
  w.streets = streets; w.signals = [];
  for (const cx of streets) for (const cy of streets) if (distToPath(cx, cy, w.loop) < 1) for (const [a, b, yaw] of [[6.4, 6.4, Math.PI], [-6.4, -6.4, 0], [-6.4, 6.4, -Math.PI / 2], [6.4, -6.4, Math.PI / 2]]) {
    put(cx + a, cy + b, 0.3, () => { addSignal(w, cx + a, cy + b, yaw); w.signals.push({ x: cx + a, y: cy + b, yaw, jx: cx, jy: cy, axis: Math.abs(Math.cos(yaw)) > 0.5 ? 'x' : 'y' }); });
  }
  // Squares and courts.
  for (const [a, c, b, d, kind] of parks) {
    const mx = (a + b) / 2, my = (c + d) / 2;
    if (kind === '1,2' || kind === '2,0') { put(mx, my, 6, () => addFountain(w, mx, my)); for (let i = 0; i < 8; i++) { const t = i * Math.PI / 4 + 0.2, x = mx + 7.5 * Math.cos(t), y = my + 7.5 * Math.sin(t); put(x, y, 0.8, () => addBench(w, x, y, t - Math.PI / 2)); } }
    const inner = kind === 'court' ? 5 : 3;
    for (let i = 0; i < (kind === 'court' ? 8 : 46); i++) { const x = a + inner + rng.u() * (b - a - 2 * inner), y = c + inner + rng.u() * (d - c - 2 * inner), on = Math.abs(x - mx) < 3 || Math.abs(y - my) < 3 || Math.hypot(x - mx, y - my) < 11; if (on || lots.some((P) => x > P[0][0] - 3 && x < P[2][0] + 3 && y > P[0][1] - 3 && y < P[2][1] + 3)) continue; if (rng.u() < 0.55) put(x, y, 2.2, () => addTree(w, x, y, rng)); else put(x, y, 1.0, () => addBush(w, x, y, 0.5 + 0.4 * rng.u(), rng)); }
    for (let i = 0; i < 9; i++) { const t = rng.u(), x = i & 1 ? mx + 4 * (rng.u() - 0.5) : a + t * (b - a), y = i & 1 ? c + t * (d - c) : my + 4 * (rng.u() - 0.5); if (!lots.some((P) => x > P[0][0] - 1 && x < P[2][0] + 1 && y > P[0][1] - 1 && y < P[2][1] + 1)) put(x, y, 0.4, () => addPerson(w, x, y, rng.u() * 6.3, rng)); }
    if (kind !== 'court') for (let x = a + 1; x < b - 0.9; x += 1.9) for (const y of [c + 0.4, d - 0.4]) if (Math.abs(x - mx) > 4) { w.objs.push(hidden(mkBox(x, y, T.h(x, y) - 0.2, 1.9, 0.6, 1.05, 0, COL.hedge))); w.models.push((g) => { g.k = KIND.leaf; g.at(x, y, T.h(x, y), 0); g.box(0, 0, -0.1, 1.9, 0.6, 0.95, LEAF[2]); g.at(); }); }
  }
  // Paint: lane marks, kerbs, crossings, tree pits, drain covers.
  w.models.push((g) => {
    const wh = [0.88, 0.88, 0.85], kerb = [0.76, 0.75, 0.72];
    for (const cs of streets) for (let k = 0; k < n; k++) for (const hz of [true, false]) {
      const s0 = streets[k], pt = (s, o) => (hz ? [s0 + s, cs + o] : [cs + o, s0 + s]), st = (p, q, r, t, hw, dz, col, step) => g.strip(T, pt(p, q), pt(r, t), hw, dz, col, 0, step);
      g.k = KIND.mark;
      for (let s = 13; s < 66; s += 6) st(s, 0, s + 3, 0, 0.07, 0.05, wh, 1.5);
      for (const o of [-1, 1]) {
        g.k = KIND.plaster; st(17, 7 * o, 63, 7 * o, 0.12, 0.06, kerb, 2); for (const [p, q] of [[5, 17], [63, 75]]) st(p, 5 * o, q, 5 * o, 0.12, 0.06, kerb, 2); for (const e of [17, 63]) st(e, 5 * o, e, 7 * o, 0.12, 0.06, kerb, 1); g.k = KIND.mark;
        for (let s = 17.2; s < 63; s += 5.72) st(s, 5.1 * o, s, 6.9 * o, 0.05, 0.05, wh, 1); st(17, 5 * o, 63, 5 * o, 0.05, 0.045, wh, 2);
        for (const e of [6.2, 71.2]) for (let q = 0.5; q < 4.8; q += 1.0) st(e, q * o, e + 2.6, q * o, 0.25, 0.05, wh, 1.3);
        st(e_stop(hz ? -o : o), 0.2 * o, e_stop(hz ? -o : o), 4.8 * o, 0.2, 0.05, wh, 1);
      }
      if (distToPath(...pt(40, 0), w.wps) < 60) { g.k = KIND.plain; for (const [s, o] of [[24, 1.9], [51, -2.2]]) { const [x, y] = pt(s, o), P = (i) => { const u = x + 0.33 * Math.cos(i * Math.PI / 7), v = y + 0.33 * Math.sin(i * Math.PI / 7); return [u, v, T.h(u, v) + 0.045]; }; for (let i = 0; i < 14; i++) g.tri([x, y, T.h(x, y) + 0.045], P(i), P(i + 1), [0.22, 0.22, 0.23]); } }
    }
  });
  const e_stop = (o) => (o > 0 ? 70.2 : 9.8); // traffic keeps right
  // Parks: gravel paths along both axes, and a round place in the middle.
  w.lawn = { gravel: true, h: 0.055, tall: 0.05, sd: (x, y) => { const q = inPark(x, y); if (!q || q[4] === 'court') return 4; const mx = Math.abs(x - (q[0] + q[2]) / 2), my = Math.abs(y - (q[1] + q[3]) / 2); return Math.min(mx - 3, my - 3, Math.hypot(mx, my) - 11); } };
  const inPark = (x, y) => parks.find(([a, c, b, d]) => x > a && x < b && y > c && y < d);
  w.groundAt = (x, y) => {
    const near = (v) => streets.reduce((m, c) => (Math.abs(v - c) < Math.abs(m) ? v - c : m), 99), dx = Math.abs(near(x)), dy = Math.abs(near(y)), road = [[0.30, 0.30, 0.32], KIND.asphalt];
    if (dx < 5 || dy < 5 || (dx < 7 && dy > 17) || (dy < 7 && dx > 17)) return road;
    const q = inPark(x, y);
    if (q || (dx > LINE + D && dy > LINE + D)) return [[0.38, 0.49, 0.27], KIND.grass];
    return null;
  };
}
