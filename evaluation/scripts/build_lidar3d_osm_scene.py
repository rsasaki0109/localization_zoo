#!/usr/bin/env python3
"""Build a scene for docs/simulator/lidar3d.html from an OpenStreetMap extract.

The input is an OSM XML file as served by the OSM API ``map`` call, e.g.

    curl -A localization-zoo-simulator-builder -o karlsruhe.osm \
      "https://api.openstreetmap.org/api/0.6/map?bbox=8.3900,49.0060,8.3985,49.0110"
    python3 evaluation/scripts/build_lidar3d_osm_scene.py karlsruhe.osm \
      --name "Karlsruhe (OpenStreetMap)" --retrieved 2026-12-19 \
      --out docs/simulator/data/karlsruhe.js

The output is a small JavaScript file that registers the scene in
``window.LZ_OSM_SCENES`` (a script, so the page also works from file://).
What is kept, and what is assumed:

* Buildings: closed ways tagged ``building`` (outer rings only; multipolygon
  relations are skipped and counted). Height from ``height``, else
  ``building:levels`` x 3.2 m (+ ``roof:levels`` x 1.6 m), else an assumed
  ``--default-levels`` (counted separately so the page can say how many).
* Trees: nodes ``natural=tree``, and ``natural=tree_row`` ways sampled every 8 m.
* Walls, fences, hedges: ``barrier`` ways extruded to 2.0 / 1.4 / 1.2 m.
* Roads: ways with a drivable ``highway`` value, for drawing and for the loop.
* Loop: the cycle in the drivable road graph whose length is closest to
  ``--loop-length``, kept ``--margin`` metres inside the extract, at least
  ``--clearance`` metres from every building wall, without hairpins
  (``--max-turn``), and checked not to
  enter any building footprint.

Map data (c) OpenStreetMap contributors, ODbL 1.0.
"""
from __future__ import annotations

import argparse
import heapq
import json
import math
import xml.etree.ElementTree as ET
from pathlib import Path

DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
            "residential", "living_street", "primary_link", "secondary_link", "tertiary_link"}
ROAD_DRAW = DRIVABLE | {"service", "pedestrian", "footway", "cycleway", "path", "steps"}
BARRIER_H = {"wall": 2.0, "retaining_wall": 1.5, "fence": 1.4, "hedge": 1.2}
LEVEL_H, ROOF_LEVEL_H = 3.2, 1.6
R_EARTH = 6378137.0


def parse_float(v: str | None) -> float | None:
    if v is None:
        return None
    try:
        return float(v.strip().split()[0].replace(",", "."))
    except (ValueError, IndexError):
        return None


def point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def seg_dist(px, py, ax, ay, bx, by) -> float:
    ex, ey = bx - ax, by - ay
    L2 = ex * ex + ey * ey
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * ex + (py - ay) * ey) / L2))
    return math.hypot(px - ax - t * ex, py - ay - t * ey)


def shortest_path(adj, src, dst, banned_edge):
    dist = {src: 0.0}
    prev = {}
    heap = [(0.0, src)]
    while heap:
        d, u = heapq.heappop(heap)
        if u == dst:
            break
        if d > dist.get(u, math.inf):
            continue
        for v, w in adj.get(u, ()):
            if {u, v} == banned_edge:
                continue
            nd = d + w
            if nd < dist.get(v, math.inf):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(heap, (nd, v))
    if dst not in dist:
        return None, math.inf
    path = [dst]
    while path[-1] != src:
        path.append(prev[path[-1]])
    return path[::-1], dist[dst]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("osm", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--key", default="karlsruhe")
    ap.add_argument("--name", required=True)
    ap.add_argument("--retrieved", required=True, help="date the extract was downloaded (YYYY-MM-DD)")
    ap.add_argument("--default-levels", type=float, default=4.0)
    ap.add_argument("--loop-length", type=float, default=1200.0)
    ap.add_argument("--margin", type=float, default=60.0)
    ap.add_argument("--clearance", type=float, default=3.0,
                    help="minimum distance from the loop to any building wall (m)")
    ap.add_argument("--max-turn", type=float, default=100.0,
                    help="largest heading change over 10 m chords along the loop (deg)")
    args = ap.parse_args()

    root = ET.parse(args.osm).getroot()
    b = root.find("bounds").attrib
    minlat, minlon, maxlat, maxlon = (float(b[k]) for k in ("minlat", "minlon", "maxlat", "maxlon"))
    lat0, lon0 = (minlat + maxlat) / 2, (minlon + maxlon) / 2
    kx = math.radians(1) * R_EARTH * math.cos(math.radians(lat0))
    ky = math.radians(1) * R_EARTH

    def xy(lat: float, lon: float) -> tuple[float, float]:
        return ((lon - lon0) * kx, (lat - lat0) * ky)

    x0, y0 = xy(minlat, minlon)
    x1, y1 = xy(maxlat, maxlon)
    nodes: dict[str, tuple[float, float]] = {}
    trees: list[tuple[float, float]] = []
    for n in root.iter("node"):
        p = xy(float(n.get("lat")), float(n.get("lon")))
        nodes[n.get("id")] = p
        if any(t.get("k") == "natural" and t.get("v") == "tree" for t in n.iter("tag")):
            trees.append(p)

    buildings, barriers, roads = [], [], []
    counts = {"height": 0, "levels": 0, "assumed": 0}
    adj: dict[str, list[tuple[str, float]]] = {}
    for w in root.iter("way"):
        tags = {t.get("k"): t.get("v") for t in w.iter("tag")}
        refs = [r.get("ref") for r in w.iter("nd") if r.get("ref") in nodes]
        if len(refs) < 2:
            continue
        pts = [nodes[r] for r in refs]
        if "building" in tags and len(refs) >= 4 and refs[0] == refs[-1]:
            h, assumed = parse_float(tags.get("height")), False
            if h is not None and h > 0:
                counts["height"] += 1
            else:
                lv = parse_float(tags.get("building:levels"))
                if lv is not None and lv > 0:
                    h = lv * LEVEL_H + (parse_float(tags.get("roof:levels")) or 0) * ROOF_LEVEL_H
                    counts["levels"] += 1
                else:
                    h, assumed = args.default_levels * LEVEL_H, True
                    counts["assumed"] += 1
            buildings.append({"p": pts[:-1], "h": round(h, 1), "a": assumed})
        elif tags.get("barrier") in BARRIER_H:
            barriers.append({"p": pts, "h": BARRIER_H[tags["barrier"]]})
        elif tags.get("natural") == "tree_row":
            for (ax, ay), (bx, by) in zip(pts, pts[1:]):
                n = max(1, int(math.hypot(bx - ax, by - ay) // 8))
                trees.extend((ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n))
        if tags.get("highway") in ROAD_DRAW and tags.get("area") != "yes":
            roads.append({"p": pts, "k": tags["highway"]})
            if tags["highway"] in DRIVABLE:
                for a, c in zip(refs, refs[1:]):
                    d = math.dist(nodes[a], nodes[c])
                    adj.setdefault(a, []).append((c, d))
                    adj.setdefault(c, []).append((a, d))
    skipped_relations = sum(1 for r in root.iter("relation")
                            if any(t.get("k") == "building" for t in r.iter("tag")))

    # Keep the loop inside the extract (so its surroundings are mapped).
    def inside(nid: str) -> bool:
        x, y = nodes[nid]
        return x0 + args.margin < x < x1 - args.margin and y0 + args.margin < y < y1 - args.margin

    adj = {u: [(v, w) for v, w in vs if inside(v)] for u, vs in adj.items() if inside(u)}
    polys = [bd["p"] for bd in buildings]

    # Building edges in a 10 m grid, for the clearance test.
    cell = 10.0
    grid: dict[tuple[int, int], list[tuple[float, float, float, float]]] = {}
    for poly in polys:
        for (ax, ay), (bx, by) in zip(poly, poly[1:] + poly[:1]):
            for gx in range(int(math.floor(min(ax, bx) / cell)), int(math.floor(max(ax, bx) / cell)) + 1):
                for gy in range(int(math.floor(min(ay, by) / cell)), int(math.floor(max(ay, by) / cell)) + 1):
                    grid.setdefault((gx, gy), []).append((ax, ay, bx, by))

    def samples(path: list[str], step: float = 2.0) -> list[tuple[float, float]]:
        out = []
        for a, c in zip(path, path[1:]):
            (ax, ay), (bx, by) = nodes[a], nodes[c]
            n = max(1, round(math.dist((ax, ay), (bx, by)) / step))
            out += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
        return out

    def clear(path: list[str]) -> bool:
        pts = samples(path)
        for px, py in pts:
            if any(point_in_poly(px, py, poly) for poly in polys):
                return False
            gx, gy = int(math.floor(px / cell)), int(math.floor(py / cell))
            for i in (-1, 0, 1):
                for j in (-1, 0, 1):
                    for e in grid.get((gx + i, gy + j), ()):
                        if seg_dist(px, py, *e) < args.clearance:
                            return False
        # The car must be able to follow it: no hairpins.
        n, k = len(pts), 5
        for i in range(n):
            (ax, ay), (bx, by), (cx, cy) = pts[i - k], pts[i], pts[(i + k) % n]
            turn = math.atan2(cy - by, cx - bx) - math.atan2(by - ay, bx - ax)
            if abs(math.degrees(math.atan2(math.sin(turn), math.cos(turn)))) > args.max_turn:
                return False
        return True

    candidates = []
    seen = set()
    for u, vs in adj.items():
        for v, w in vs:
            e = frozenset((u, v))
            if e in seen:
                continue
            seen.add(e)
            path, d = shortest_path(adj, v, u, {u, v})
            if path is None:
                continue
            cycle = [u] + path  # u -> v ... -> u
            length = d + w
            if len(set(cycle[:-1])) != len(cycle) - 1:
                continue
            candidates.append((abs(length - args.loop_length), cycle))
    candidates.sort(key=lambda c: c[0])
    best = next((cycle for _, cycle in candidates if clear(cycle)), None)
    if best is None:
        raise SystemExit("no drivable loop found")
    loop = [nodes[n] for n in best[:-1]]
    loop_len = sum(math.dist(a, b) for a, b in zip(loop, loop[1:] + loop[:1]))

    r2 = lambda p: [round(p[0], 2), round(p[1], 2)]  # noqa: E731
    scene = {
        "name": args.name,
        "bbox": [minlon, minlat, maxlon, maxlat],
        "retrieved": args.retrieved,
        "source": f"https://api.openstreetmap.org/api/0.6/map?bbox={minlon},{minlat},{maxlon},{maxlat}",
        "attribution": "Map data \u00a9 OpenStreetMap contributors, ODbL 1.0",
        "bounds": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
        "levelHeight": LEVEL_H,
        "defaultLevels": args.default_levels,
        "counts": {**counts, "buildings": len(buildings), "skippedRelations": skipped_relations,
                   "trees": len(trees), "barriers": len(barriers), "roads": len(roads)},
        "loopLength": round(loop_len, 1),
        "buildings": [{"p": [r2(p) for p in bd["p"]], "h": bd["h"], **({"a": 1} if bd["a"] else {})} for bd in buildings],
        "trees": [r2(p) for p in trees],
        "barriers": [{"p": [r2(p) for p in br["p"]], "h": br["h"]} for br in barriers],
        "roads": [{"p": [r2(p) for p in rd["p"]], "k": rd["k"]} for rd in roads],
        "loop": [r2(p) for p in loop],
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(scene, separators=(",", ":"))
    args.out.write_text(
        "// Generated by evaluation/scripts/build_lidar3d_osm_scene.py. Do not edit.\n"
        f"// {scene['attribution']}\n"
        f"(window.LZ_OSM_SCENES = window.LZ_OSM_SCENES || {{}})[{json.dumps(args.key)}] = {body};\n")
    print(f"{args.out}: {len(buildings)} buildings ({counts}), {skipped_relations} building relations skipped, "
          f"{len(trees)} trees, {len(barriers)} barriers, {len(roads)} roads, loop {loop_len:.0f} m "
          f"({len(loop)} nodes), {args.out.stat().st_size / 1024:.0f} KiB")


if __name__ == "__main__":
    main()
