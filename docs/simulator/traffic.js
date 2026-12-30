'use strict';
// Moving road users for lidar3d.html: cars, buses and pedestrians. Shares the helpers and models of the page and scene3d.js.
// Each actor is { x, y, z, yaw, v (m/s), key, mesh, objs(), lm }: `mesh` draws it around the origin, `objs` gives the
// shapes that the LiDAR and the occlusion test see, `lm` its landmarks for VO as [x, y, z, rank] in its own frame.

// Points on the faces of a box, as makeLandmarks puts on parked cars.
function boxMarks(rng, x0, z0, L, W, H) {
  const out = [];
  for (const [fx, fy, h, w] of [[1, 0, L / 2, W / 2], [-1, 0, L / 2, W / 2], [0, 1, W / 2, L / 2], [0, -1, W / 2, L / 2]])
    for (let k = Math.floor(0.7 * w * H + rng.u()); k > 0; k--) { const a = (2 * rng.u() - 1) * w; out.push([x0 + fx * h + (fy ? a : 0), fy * h + (fx ? a : 0), z0 + rng.u() * H, rng.u()]); }
  return out;
}
function makeCarActor(rng, bus) {
  if (bus) {
    const c = Math.floor(rng.u() * 3);
    return { L: 11.6, W: 2.5, key: `bus${c}`, mesh: (g) => drawBus(g, BUS_PAINT[c]), objs: (a) => [mkBox(a.x, a.y, a.z + 0.3, 11.6, 2.5, 2.75, a.yaw, METAL)], lm: boxMarks(rng, 0, 0.3, 11.6, 2.5, 2.75) };
  }
  const r = rng.u(), t = r < 0.34 ? 'hatch' : r < 0.52 ? 'sedan' : r < 0.74 ? 'wagon' : r < 0.92 ? 'suv' : 'van', m = CARS[t], p = Math.floor(rng.u() * PAINT.length), x0 = (m.xa + m.xb) / 2, x1 = (m.xc + m.xd) / 2;
  return { L: m.L, W: m.W, key: t, tint: PAINT[p], mesh: (g, far) => drawCar(g, m, TINT, far), far: true, objs: (a) => carBoxes(m, a.x, a.y, a.z, a.yaw, PAINT[p]),
    lm: [...boxMarks(rng, 0, 0.22, m.L * 0.97, m.W * 0.96, m.belt - 0.25), ...boxMarks(rng, (x0 + x1) / 2, m.belt - 0.05, x1 - x0, m.W * 0.8, m.H - m.belt + 0.04)] };
}
function makeWalker(rng) {
  const look = Math.floor(rng.u() * 8), lm = [];
  for (let k = 0; k < 6; k++) { const a = 2 * Math.PI * rng.u(); lm.push([0.21 * Math.cos(a), 0.21 * Math.sin(a), 0.1 + 1.55 * rng.u(), rng.u()]); }
  const a = { L: 0.5, W: 0.5, person: true, gone: 0, lm, objs: (q) => [mkCyl(q.x, q.y, 0.21, q.z, q.z + 1.72, METAL)] };
  // Eight drawings per stride of 1.4 m; the last one stands still.
  a.pose = () => { const f = a.v > 0.05 ? Math.floor(a.gone / 1.4 * 8) % 8 : 8; a.key = `man${look}.${f}`; a.mesh = (g) => drawPerson(g, makeRng(977 * look + 5), f < 8 ? f * Math.PI / 4 : undefined); };
  a.v = 0; a.pose();
  return a;
}

const LANE = 2.4; // distance of a lane's centre from the middle of the street

class Traffic {
  constructor(world, path, amount, rng) {
    Object.assign(this, { w: world, path, amount, rng, actors: [], lanes: [], junctions: [], t: 0 });
    if (world.streets) this.initGrid(); else this.initRoute(world.route || {});
    this.place();
  }
  add(a) { a.id = this.actors.length; this.actors.push(a); return a; }

  // ---- a grid of streets with signals
  initGrid() {
    const { w, rng, amount } = this, all = w.streets, st = all.slice(1, -1), lo = w.B[0] + 3, hi = w.B[2] - 3, n = this.path.length;
    // Junctions, and where the simulated car passes them: runs of path points, with the axis it keeps or a turn.
    for (const x of all) for (const y of all) {
      const runs = [], on = this.path.map((p) => Math.hypot(p[0] - x, p[1] - y) < 13);
      for (let i = 0; i < n; i++) if (on[i] && !on[(i - 1 + n) % n]) {
        let k = i; while (on[k % n]) k++;
        const dir = (j) => { const a = this.path[j % n], b = this.path[(j + 2) % n]; return Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 'x' : 'y'; };
        const a = dir(i), b = dir(k - 3); runs.push({ i, len: k - i, green: a === b ? a : 'none' });
      }
      const here = runs.find((r) => (n - r.i) % n < r.len), axis = rng.u() < 0.5 ? 'x' : 'y';
      this.junctions.push({ x, y, runs, cur: here ? here.green : axis, next: null, clear: 0, age: 14 * rng.u(), crossing: 0 });
    }
    this.jAt = (x, y) => this.junctions.find((j) => j.x === x && j.y === y);
    // Two lanes per street; traffic keeps right and goes straight on, and re-enters at the other end.
    for (const c of st) for (const hz of [true, false]) for (const dir of [1, -1]) {
      const off = c + (hz ? -dir : dir) * LANE, lane = { hz, dir, off, lo: dir > 0 ? lo : -hi, len: hi - lo, cars: [], stops: st.map((s) => ({ q: dir * s, j: hz ? this.jAt(s, c) : this.jAt(c, s) })) };
      const m = Math.round(4 * amount + 0.6 * (rng.u() - 0.5));
      for (let i = 0; i < m; i++) {
        const a = makeCarActor(rng, rng.u() < 0.08); a.q = lane.lo + lane.len * (i + 0.2 + 0.5 * rng.u()) / m; a.v0 = 7 + 3 * rng.u(); a.v = a.v0;
        for (const s of lane.stops) if (a.q > s.q - 34 && a.q < s.q + 14) { a.q = s.q - 12 - a.L / 2; a.v = 0; }
        const e = w.wps[0], eq = dir * (hz ? e[0] : e[1]);
        const b = lane.cars[lane.cars.length - 1];
        if ((Math.abs((hz ? e[1] : e[0]) - off) < 2 && Math.abs(a.q - eq) < 26) || (b && a.q - b.q < (a.L + b.L) / 2 + 2)) continue;
        lane.cars.push(this.add(a)); a.lane = lane;
      }
      this.lanes.push(lane);
    }
    // Pedestrians: around each block on the inner edge of the pavement, and to and fro over the crossings.
    const o = 10.45; this.rings = [];
    for (let i = 0; i + 1 < all.length; i++) for (let j = 0; j + 1 < all.length; j++) {
      const x0 = all[i] + o, x1 = all[i + 1] - o, y0 = all[j] + o, y1 = all[j + 1] - o;
      if (Math.min(...[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], [x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2]].map((p) => distToPath(p[0], p[1], w.wps))) > 20) continue;
      const S0 = x1 - x0, S1 = y1 - y0, len = 2 * (S0 + S1), rev = rng.u() < 0.5, ring = { len, men: [] }, m = Math.round(6 * amount);
      ring.at = (q) => {
        q = ((rev ? -q : q) % len + len) % len; const f = rev ? Math.PI : 0;
        if (q < S0) return [x0 + q, y0, f]; q -= S0; if (q < S1) return [x1, y0 + q, Math.PI / 2 + f]; q -= S1; if (q < S0) return [x1 - q, y1, Math.PI + f]; return [x0, y1 - (q - S0), -Math.PI / 2 + f];
      };
      for (let k = 0; k < m; k++) { const a = this.add(makeWalker(rng)); a.q = len * (k + 0.7 * rng.u()) / m; a.v0 = 1.1 + 0.5 * rng.u(); ring.men.push(a); a.ring = ring; }
      this.rings.push(ring);
    }
    this.crossers = [];
    for (const j of this.junctions) if (j.runs.length) for (const axis of ['x', 'y']) for (const s of [-1, 1]) for (let k = 0; k < Math.floor(0.9 * amount + rng.u()); k++) {
      const a = this.add(makeWalker(rng)), e = 7.5 * s + (k % 3 - 1) * 0.7; a.side = rng.u() < 0.5 ? -1 : 1; a.u = 5.9 * a.side; a.v0 = 1.6 + 0.3 * rng.u();
      Object.assign(a, { j, axis, e }); this.crossers.push(a);
    }
  }
  stepGrid(dt, ego) {
    const n = this.path.length, horizon = Math.max(60, 9 * ego.top) / PATH_STEP;
    for (const j of this.junctions) j.busy = 0;
    for (const l of this.lanes) for (const a of l.cars) for (const s of l.stops) if (a.q + a.L / 2 > s.q - 9 && a.q - a.L / 2 < s.q + 5) s.j.busy++;
    for (const j of this.junctions) {
      // The signals let the simulated car through: it never has to stop, and nobody crosses its way.
      let want = null, best = Infinity;
      for (const r of j.runs) { const d = (r.i - ego.idx + n) % n, inside = (ego.idx - r.i + n) % n < r.len; if ((inside || d < horizon) && (inside ? 0 : d) < best) { best = inside ? 0 : d; want = r.green; } }
      j.age += dt; j.held = want !== null;
      if (want === null && j.cur !== null && j.age > 14) want = j.cur === 'x' ? 'y' : 'x';
      if (want === null && j.cur === 'none') want = 'x';
      if (j.cur !== null) { if (want !== null && want !== j.cur) { j.was = j.cur; j.cur = null; j.next = want; j.clear = 3.5; } }
      else { if (want !== null && j.held) j.next = want; j.clear -= dt; if (j.clear <= 0 && !j.crossing && !j.busy) { j.cur = j.next; j.age = 0; } }
    }
    const ex = Math.cos(ego.yaw), ey = Math.sin(ego.yaw);
    for (const l of this.lanes) {
      const eq = l.dir * (l.hz ? ego.x : ego.y), inLane = Math.abs((l.hz ? ego.y : ego.x) - l.off) < 2 && l.dir * (l.hz ? ex : ey) > 0.5;
      l.cars.sort((a, b) => b.q - a.q);
      const m = l.cars.length;
      for (let i = 0; i < m; i++) {
        const a = l.cars[i], front = a.q + a.L / 2; let gap = Infinity, tail = Infinity;
        if (m > 1) { const b = l.cars[(i - 1 + m) % m]; tail = (i ? b.q : b.q + l.len) - b.L / 2; gap = tail - front - 2; if (b.v > 4) tail = Infinity; }
        // Wait at the line for green, and until there is room behind the junction.
        for (const s of l.stops) if (s.j.cur !== (l.hz ? 'x' : 'y') || (tail > s.q - 9 && tail < s.q + 9 + a.L)) { const d = s.q - 10.3 - front; if (d > -0.6 && d > a.v * a.v / 9 - 1) gap = Math.min(gap, d); }
        if (inLane && eq > a.q) gap = Math.min(gap, eq - 3.2 - front - 3);
        a.v = Math.max(0, Math.min(a.v + 2 * dt, a.v0, Math.sqrt(5 * Math.max(0, gap)), Math.max(0, gap) / dt));
      }
      // Cars just ahead of the simulated car keep out of its way.
      if (inLane) { let q = eq, pv = 0; for (let i = m - 1; i >= 0; i--) { const a = l.cars[i]; if (a.q <= eq || a.q > q + 40) continue; const need = q + (q === eq ? 7 : 4) + a.L / 2 + 0.6 * ego.v; if (a.q < need) a.v = Math.max(a.v, pv, Math.min(ego.v + 4, ego.v + 0.8 * (need - a.q))); q = a.q + a.L / 2; pv = a.v; } }
      for (const a of l.cars) { a.q += a.v * dt; if (a.q > l.lo + l.len) a.q -= l.len; }
    }
    for (const r of this.rings) r.men.forEach((a, i) => {
      const b = r.men[(i + 1) % r.men.length], gap = b === a ? 9 : ((b.q - a.q) % r.len + r.len) % r.len - 0.9;
      a.v = Math.max(0, Math.min(a.v0, 1.5 * gap)); a.q += a.v * dt; a.gone += a.v * dt;
    });
    // A pedestrian crosses the arm of one axis at the start of the other axis' green, if the simulated car is not on its way.
    for (const a of this.crossers) {
      const j = a.j;
      if (!a.walk) { a.v = 0; if (j.cur === (a.axis === 'x' ? 'y' : 'x') && !j.held && j.age > 1 && j.age < 4) { a.walk = true; j.crossing++; } }
      if (a.walk) { a.v = a.v0; a.u -= a.side * a.v * dt; a.gone += a.v * dt; if (a.u * a.side < -5.9) { a.side = -a.side; a.walk = false; j.crossing--; } }
    }
  }

  // ---- scenes with one road: cars ahead of the simulated car, and pedestrians beside the road
  initRoute({ lead = 0, walk = [], inside = () => false, walkers = 1 }) {
    const { path, w, rng, amount } = this, n = path.length, k = Math.round(4 / PATH_STEP);
    // Averaged over ±4 m, so that corners are round.
    this.sm = path.map((_, i) => { let x = 0, y = 0; for (let j = -k; j <= k; j++) { const p = path[(i + j + n) % n]; x += p[0]; y += p[1]; } return [x / (2 * k + 1), y / (2 * k + 1)]; });
    this.len = n * PATH_STEP;
    this.on = (s, off = 0) => {
      const at = (q) => { const f = ((q / PATH_STEP) % n + n) % n, i = Math.floor(f), a = this.sm[i], b = this.sm[(i + 1) % n]; return [a[0] + (b[0] - a[0]) * (f - i), a[1] + (b[1] - a[1]) * (f - i)]; };
      const [x, y] = at(s), a = at(s - 1.3), b = at(s + 1.3), yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return [x - off * Math.sin(yaw), y + off * Math.cos(yaw), yaw];
    };
    this.lead = [];
    for (let i = 0; i < Math.round(lead * amount); i++) { const a = this.add(makeCarActor(rng, false)); a.s = 18 + 12 * i; a.v = 0; a.ph = rng.u() * 6.3; this.lead.push(a); }
    // One pedestrian per free 18 m stretch, walking up and down in it.
    const cells = new Map(), key = (x, y) => vkey(Math.floor(x / 6), Math.floor(y / 6), 0);
    for (const o of w.objs) {
      const z = w.T.h(o.cx, o.cy), low = o.type === 'box' ? o.zc - o.hz : o.type === 'sph' ? o.cz - o.r : o.type === 'tri' ? z + 9 : o.z0;
      if (low > z + 1.9 || distToPath(o.cx, o.cy, w.wps) > 14 + o.br) continue;
      for (let x = o.cx - o.br - 6; x <= o.cx + o.br + 6; x += 6) for (let y = o.cy - o.br - 6; y <= o.cy + o.br + 6; y += 6) { const q = key(x, y); if (!cells.has(q)) cells.set(q, []); cells.get(q).push(o); }
    }
    const gap = (o, x, y) => {
      const dx = x - o.cx, dy = y - o.cy;
      if (o.type === 'box') return Math.hypot(Math.max(0, Math.abs(o.c * dx + o.s * dy) - o.hx), Math.max(0, Math.abs(-o.s * dx + o.c * dy) - o.hy));
      if (o.type === 'wall') { const t = Math.max(0, Math.min(1, ((x - o.ax) * o.ex + (y - o.ay) * o.ey) / (o.ex ** 2 + o.ey ** 2))); return Math.hypot(x - o.ax - t * o.ex, y - o.ay - t * o.ey); }
      return Math.hypot(dx, dy) - o.br;
    };
    const free = (x, y) => distToPath(x, y, w.wps) > 2.1 && !(cells.get(key(x, y)) || []).some((o) => gap(o, x, y) < 0.45) && !inside(x, y);
    this.walk = [];
    if (walk.length) for (let s = 0; s + 18 <= this.len; s += 20) for (const side of [-1, 1]) {
      const pick = rng.u(), o = walk.find((d) => { for (let q = 0; q <= 18; q += 0.75) if (!free(...this.on(s + q, side * d))) return false; return true; }), a = makeWalker(rng), u = rng.u();
      if (o === undefined || pick > 0.4 * amount * walkers) continue;
      Object.assign(this.add(a), { s0: s, u: 18 * u, dir: pick * 1e3 % 1 < 0.5 ? -1 : 1, off: side * o, v0: u < 0.25 ? 2.6 : 1.1 + 0.6 * u }); this.walk.push(a);
    }
  }
  stepRoute(dt, ego) {
    // Arc length of the simulated car along the road, from its position between the path points.
    const n = this.path.length, p = this.path[ego.idx], q = this.path[(ego.idx + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    let s = (ego.idx + ((ego.x - p[0]) * (q[0] - p[0]) + (ego.y - p[1]) * (q[1] - p[1])) / (L * L)) * PATH_STEP, back = s;
    this.lead.forEach((a, i) => {
      const d = ((a.s - back) % this.len + this.len) % this.len, want = (i ? 8 : 12) + 0.8 * ego.v + 1.5 * Math.sin(this.t / 6 + a.ph);
      const v = Math.max(0, ego.v + 0.5 * (want - d)); a.v += Math.max(-4 * dt, Math.min(4 * dt, v - a.v)); a.s += a.v * dt; back = a.s;
    });
    for (const a of this.walk) { a.v = a.v0; a.u += a.dir * a.v * dt; a.gone += a.v * dt; if (a.u < 0 || a.u > 18) { a.dir = -a.dir; a.u = Math.max(0, Math.min(18, a.u)); } }
  }

  place() {
    const T = this.w.T;
    for (const a of this.actors) {
      if (a.lane) { const l = a.lane, p = l.dir * a.q; [a.x, a.y] = l.hz ? [p, l.off] : [l.off, p]; a.yaw = (l.hz ? 0 : Math.PI / 2) + (l.dir > 0 ? 0 : Math.PI); }
      else if (a.ring) [a.x, a.y, a.yaw] = a.ring.at(a.q);
      else if (a.j) { [a.x, a.y] = a.axis === 'x' ? [a.j.x + a.e, a.j.y + a.u] : [a.j.x + a.u, a.j.y + a.e]; a.yaw = (a.axis === 'x' ? Math.PI / 2 : 0) + (a.side > 0 ? Math.PI : 0); }
      else if (a.off !== undefined) { [a.x, a.y, a.yaw] = this.on(a.s0 + a.u, a.off); if (a.dir < 0) a.yaw += Math.PI; }
      else [a.x, a.y, a.yaw] = this.on(a.s);
      a.z = T.h(a.x, a.y);
      if (a.person) a.pose();
    }
  }
  step(dt, ego) {
    this.t += dt;
    if (this.w.streets) this.stepGrid(dt, ego); else this.stepRoute(dt, ego);
    this.place();
  }
  // Shapes within R of (x, y), each with its velocity, so that a sweep sees them move.
  objs(x, y, R) {
    const out = [];
    for (const a of this.actors) if (Math.hypot(a.x - x, a.y - y) < R + 8) for (const o of a.objs(a)) { o.v = [a.v * Math.cos(a.yaw), a.v * Math.sin(a.yaw), 0]; out.push(o); }
    return out;
  }
  // Landmarks on moving objects, in the world frame: f(id, point, rank).
  marks(x, y, R, f) {
    for (const a of this.actors) if (Math.hypot(a.x - x, a.y - y) < R + 8) {
      const c = Math.cos(a.yaw), s = Math.sin(a.yaw); a.lm.forEach(([u, v, h, r], k) => f(1e8 + a.id * 1000 + k, [a.x + c * u - s * v, a.y + s * u + c * v, a.z + h], r));
    }
  }
  // The lit lamp of each signal: 0 red, 1 amber, 2 green.
  lamps() {
    return (this.w.signals || []).map((s) => { const j = this.jAt(s.jx, s.jy), ax = s.axis, on = j.cur === ax ? 2 : j.cur === null && j.clear > 1.8 && j.was === ax ? 1 : 0; return { x: s.x, y: s.y, z: this.w.T.h(s.x, s.y), yaw: s.yaw, key: `lamp${on}`, mesh: (g) => drawLamp(g, on) }; });
  }
}
