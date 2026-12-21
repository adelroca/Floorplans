// Derived data: enclosed spaces, net areas, house side, adjacency, stair checks.
import { buildGraph, findFaces, netFace, wallPolygon, pointInPolygon, centroid, bbox, boxPolygon, dist } from './geometry.js';
import { CATEGORIES } from './schema.js';

const cache = new WeakMap();

/** Spaces of a floor: [{face, net:{area,rings}, room|null, centroid}] — cached per walls array identity+content. */
export function analyzeFloor(floor) {
  const key = JSON.stringify(floor.walls);
  const c = cache.get(floor);
  if (c && c.key === key) return attachRooms(floor, c.base);
  const graph = buildGraph(floor.walls);
  // ends that touch another wall get extended by half thickness (clean corners)
  const endDeg = (p) => {
    let n = 0;
    for (const w of floor.walls) { if (dist(w.a, p) < 0.03) n++; if (dist(w.b, p) < 0.03) n++; }
    return n;
  };
  const wallPolys = floor.walls.map((w) => wallPolygon(w, endDeg(w.a) > 1, endDeg(w.b) > 1));
  const faces = findFaces(graph);
  const spaces = faces.map((f) => {
    const net = netFace(f, wallPolys);
    return { face: f, net, centroid: centroid(f.poly) };
  }).filter((s) => s.net.area > 0.2);
  const base = { graph, wallPolys, spaces };
  cache.set(floor, { key, base });
  return attachRooms(floor, base);
}

function attachRooms(floor, base) {
  const spaces = base.spaces.map((s) => ({ ...s, room: null }));
  // smallest containing space wins (nested shapes)
  const orphans = [];
  for (const r of floor.rooms) {
    let best = null;
    for (const s of spaces) if (pointInPolygon(r, s.face.poly) && (!best || s.face.area < best.face.area)) best = s;
    if (best && !best.room) best.room = r; else orphans.push(r);
  }
  return { ...base, spaces, orphans };
}

/** Building bounding box of a floor (walls). */
export function floorBounds(floor) {
  const pts = floor.walls.flatMap((w) => [w.a, w.b]);
  return pts.length ? bbox(pts) : null;
}

export function houseSide(room, floor, project, space) {
  if (room.side && room.side !== 'auto') return room.side;
  const b = floorBounds(floor);
  if (!b) return 'Street-side';
  const c = space ? space.centroid : room;
  const s = project.streetSide || 'bottom';
  const t = s === 'top' || s === 'bottom' ? (c.y - b.minY) / (b.h || 1) : (c.x - b.minX) / (b.w || 1);
  const nearStreet = s === 'top' || s === 'left' ? t < 0.5 : t >= 0.5;
  return nearStreet ? 'Street-side' : 'Garden-side';
}

/** TRUE if the room shares a wall with a commons space on its floor, or sits under a commons space of the floor above. */
export function nearCommons(room, space, floor, analysis, floorAbove) {
  if (room.nearCommons === true || room.nearCommons === false) return room.nearCommons;
  if (!space) return false;
  const myEdges = new Set(space.face.edges);
  for (const s of analysis.spaces) {
    if (s === space || !s.room || s.room.category !== 'commons') continue;
    if (s.face.edges.some((e) => myEdges.has(e))) return true;
  }
  if (floorAbove) {
    const up = analyzeFloor(floorAbove);
    for (const s of up.spaces) {
      if (!s.room || s.room.category !== 'commons') continue;
      if (pointInPolygon(space.centroid, s.face.poly) || pointInPolygon(s.centroid, space.face.poly)) return true;
    }
  }
  return false;
}

/** Stairs that have no matching stair (same linkId or overlapping) on the adjacent floor. */
export function stairWarnings(floors) {
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  const warn = [];
  const overlaps = (s, t) => {
    const P = boxPolygon(s), Q = boxPolygon(t);
    return P.some((p) => pointInPolygon(p, Q)) || Q.some((q) => pointInPolygon(q, P)) || pointInPolygon({ x: s.x, y: s.y }, Q);
  };
  sorted.forEach((f, i) => {
    for (const s of f.stairs) {
      const up = sorted[i + 1], down = sorted[i - 1];
      const linked = (g) => g && g.stairs.some((t) => t.linkId === s.linkId || overlaps(s, t));
      if (s.dir === 'up' && up && !linked(up)) warn.push({ floor: f, stair: s, msg: `Stair on ${f.name} goes up but nothing on ${up.name}` });
      if (s.dir === 'down' && down && !linked(down)) warn.push({ floor: f, stair: s, msg: `Stair on ${f.name} goes down but nothing on ${down.name}` });
      if (!linked(up) && !linked(down) && sorted.length > 1) warn.push({ floor: f, stair: s, msg: `Stair on ${f.name} is not linked to any other floor` });
    }
  });
  // dedupe per stair
  const seen = new Set();
  return warn.filter((w) => !seen.has(w.stair.id) && seen.add(w.stair.id));
}

export const categoryColor = (cat) => (CATEGORIES[cat] || CATEGORIES.other).color;
