// Pure 2D geometry helpers. World units are metres, y axis points down (screen-like).
// No DOM, no storage: shared by the browser editor and the server (API / MCP).
import polygonClipping from 'polygon-clipping';

export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const cross = (a, b) => a.x * b.y - a.y * b.x;
export const len = (a) => Math.hypot(a.x, a.y);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
export const perp = (a) => ({ x: -a.y, y: a.x });
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const round = (v, step = 0.001) => Math.round(v / step) * step;

/** Closest point on segment ab to p, with param t in [0,1]. */
export function projectOnSegment(p, a, b) {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  let t = l2 ? dot(sub(p, a), ab) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q = lerp(a, b, t);
  return { t, point: q, d: dist(p, q) };
}

/** Intersection of segments p1p2 and p3p4 (params t,u), or null if parallel. */
export function segIntersect(p1, p2, p3, p4) {
  const r = sub(p2, p1), s = sub(p4, p3);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const qp = sub(p3, p1);
  return { t: cross(qp, s) / den, u: cross(qp, r) / den };
}

/** Signed area (shoelace). Positive = clockwise on screen (y down). */
export function signedArea(poly) {
  let s = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}
export const area = (poly) => Math.abs(signedArea(poly));

export function centroid(poly) {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    const c = p.x * q.y - q.x * p.y;
    a += c; cx += (p.x + q.x) * c; cy += (p.y + q.y) * c;
  }
  if (Math.abs(a) < 1e-9) {
    const m = poly.reduce((s, p) => add(s, p), { x: 0, y: 0 });
    return mul(m, 1 / poly.length);
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function bbox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Rectangle (as polygon) for a rotated box centred on (x,y). rot in degrees. */
export function boxPolygon({ x, y, w, h, rot = 0 }) {
  const r = (rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([dx, dy]) => ({
    x: x + dx * c - dy * s,
    y: y + dx * s + dy * c,
  }));
}

/** Point in local coordinates of a rotated box. */
export function toBoxLocal(p, { x, y, rot = 0 }) {
  const r = (-rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const dx = p.x - x, dy = p.y - y;
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

/** Rectangle polygon for a wall, extended by half thickness at the ends listed in `extend`. */
export function wallPolygon(w, extendA = true, extendB = true) {
  const d = norm(sub(w.b, w.a));
  const n = mul(perp(d), w.thickness / 2);
  const a = extendA ? sub(w.a, mul(d, w.thickness / 2)) : w.a;
  const b = extendB ? add(w.b, mul(d, w.thickness / 2)) : w.b;
  return [add(a, n), add(b, n), sub(b, n), sub(a, n)];
}

/**
 * Build a planar graph from wall centrelines: walls are split at every
 * intersection / T-junction, close points are merged.
 * Returns { nodes:[{x,y}], edges:[{u,v,walls:Set}] , degree:[] }.
 */
export function buildGraph(walls, tol = 0.03) {
  const segs = walls.filter((w) => dist(w.a, w.b) > tol);
  const cuts = segs.map(() => [0, 1]);
  for (let i = 0; i < segs.length; i++) {
    const A = segs[i], la = dist(A.a, A.b);
    for (let j = i + 1; j < segs.length; j++) {
      const B = segs[j], lb = dist(B.a, B.b);
      const hit = segIntersect(A.a, A.b, B.a, B.b);
      if (hit) {
        const ea = tol / la, eb = tol / lb;
        if (hit.t > -ea && hit.t < 1 + ea && hit.u > -eb && hit.u < 1 + eb) {
          cuts[i].push(Math.max(0, Math.min(1, hit.t)));
          cuts[j].push(Math.max(0, Math.min(1, hit.u)));
          continue;
        }
      }
      // endpoint touching the other segment (handles collinear overlaps too)
      for (const [P, Q, k, L] of [[B.a, A, i, la], [B.b, A, i, la], [A.a, B, j, lb], [A.b, B, j, lb]]) {
        const pr = projectOnSegment(P, Q.a, Q.b);
        if (pr.d < tol) cuts[k].push(pr.t);
      }
    }
  }
  const nodes = [];
  const cell = tol * 2;
  const grid = new Map();
  const nodeId = (p) => {
    const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(gx + dx + ',' + (gy + dy));
      if (list) for (const id of list) if (dist(nodes[id], p) < tol) return id;
    }
    const id = nodes.length;
    nodes.push({ x: p.x, y: p.y });
    const k = gx + ',' + gy;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(id);
    return id;
  };
  const edgeMap = new Map();
  segs.forEach((w, i) => {
    const ts = [...new Set(cuts[i].map((t) => Math.round(t * 1e6) / 1e6))].sort((a, b) => a - b);
    let prev = nodeId(lerp(w.a, w.b, ts[0]));
    for (let k = 1; k < ts.length; k++) {
      const cur = nodeId(lerp(w.a, w.b, ts[k]));
      if (cur !== prev) {
        const key = prev < cur ? prev + '-' + cur : cur + '-' + prev;
        if (!edgeMap.has(key)) edgeMap.set(key, { u: Math.min(prev, cur), v: Math.max(prev, cur), walls: new Set() });
        edgeMap.get(key).walls.add(w.id);
      }
      prev = cur;
    }
  });
  const edges = [...edgeMap.values()];
  const degree = new Array(nodes.length).fill(0);
  for (const e of edges) { degree[e.u]++; degree[e.v]++; }
  return { nodes, edges, degree };
}

/** Enclosed faces of the planar graph (outer faces removed). Each face: {poly:[{x,y}], edges:[edge]} */
export function findFaces(graph) {
  const { nodes } = graph;
  // prune dangling edges iteratively
  let edges = graph.edges.slice();
  for (;;) {
    const deg = new Array(nodes.length).fill(0);
    for (const e of edges) { deg[e.u]++; deg[e.v]++; }
    const kept = edges.filter((e) => deg[e.u] > 1 && deg[e.v] > 1);
    if (kept.length === edges.length) break;
    edges = kept;
  }
  const out = new Map(); // node -> [{to, ang, edge}]
  for (const e of edges) {
    for (const [a, b] of [[e.u, e.v], [e.v, e.u]]) {
      if (!out.has(a)) out.set(a, []);
      out.get(a).push({ to: b, ang: Math.atan2(nodes[b].y - nodes[a].y, nodes[b].x - nodes[a].x), edge: e });
    }
  }
  for (const l of out.values()) l.sort((p, q) => p.ang - q.ang);
  const seen = new Set();
  const faces = [];
  for (const [start, list] of out) {
    for (const h of list) {
      const k0 = start + '>' + h.to;
      if (seen.has(k0)) continue;
      const ids = [], fe = [];
      let u = start, cur = h, guard = 0;
      while (guard++ < 10000) {
        const key = u + '>' + cur.to;
        if (seen.has(key)) break;
        seen.add(key);
        ids.push(u); fe.push(cur.edge);
        const v = cur.to, lv = out.get(v);
        const idx = lv.findIndex((x) => x.to === u);
        // next half-edge: previous in angular order around v (turn as far as possible one way)
        cur = lv[(idx - 1 + lv.length) % lv.length];
        u = v;
      }
      if (ids.length >= 3) {
        const poly = ids.map((i) => nodes[i]);
        const sa = signedArea(poly);
        if (sa > 1e-6) faces.push({ poly, edges: fe, area: sa });
      }
    }
  }
  return faces;
}

/** Net polygon(s) of a face once wall thickness is removed. Requires polygonClipping (global). */
export { polygonClipping };
export function netFace(face, wallPolys) {
  const pc = polygonClipping;
  const ring = face.poly.map((p) => [p.x, p.y]);
  if (!pc) return { area: face.area, rings: [ring] };
  try {
    const res = pc.difference([ring], ...wallPolys.map((wp) => [wp.map((p) => [p.x, p.y])]));
    let best = null, bestA = 0;
    for (const polyg of res) {
      let a = 0;
      polyg.forEach((r, i) => { const ar = area(r.map(([x, y]) => ({ x, y }))); a += i === 0 ? ar : -ar; });
      if (a > bestA) { bestA = a; best = polyg; }
    }
    return { area: bestA, rings: best || [] };
  } catch (e) {
    return { area: face.area, rings: [ring] };
  }
}
