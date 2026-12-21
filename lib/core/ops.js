// Command API: every change to a project goes through these operations.
// The same list is used by the UI, by the in-app "Ask Claude" assistant and,
// once the tool is hosted, by an MCP server (one MCP tool per op, or one
// `apply_ops` tool taking this exact JSON). Keep ops pure-JSON and idempotent where possible.

import { uid, DEFAULTS, CATEGORIES, newFloor, floorName } from './schema.js';
import { dist, projectOnSegment, sub, add, mul, norm, pointInPolygon } from './geometry.js';
import { analyzeFloor } from './analysis.js';

const r3 = (v) => Math.round(v * 1000) / 1000;
const pt = (p) => ({ x: r3(+p.x), y: r3(+p.y) });

export const OP_SPECS = [
  { op: 'add_wall', args: '{floorId, a:{x,y}, b:{x,y}, thickness?, kind?:"wall"|"partition"}', doc: 'Add a straight wall or partition (metres).' },
  { op: 'update_wall', args: '{floorId, id, a?, b?, thickness?, kind?}', doc: 'Move an endpoint or change thickness.' },
  { op: 'delete', args: '{floorId, id}', doc: 'Delete any element (wall, opening, skylight, stair, room) by id. Deleting a wall deletes its openings.' },
  { op: 'add_opening', args: '{floorId, wallId, kind:"door"|"window", offset, width?, thickness?, hinge?, swing?}', doc: 'Door/window on a wall; offset = metres from wall.a to the opening centre.' },
  { op: 'update_opening', args: '{floorId, id, offset?, width?, thickness?, hinge?, swing?, kind?}', doc: '' },
  { op: 'add_skylight', args: '{floorId, x, y, w?, h?, rot?}', doc: 'Roof window (velux), seen from above.' },
  { op: 'add_stair', args: '{floorId, x, y, w?, h?, rot?, linkId?, dir?}', doc: 'Stairwell box; same linkId on several floors = same stairwell.' },
  { op: 'update_item', args: '{floorId, id, ...fields}', doc: 'Update a skylight, stair or room fields (x, y, w, h, rot, category, typology, label, side, nearCommons).' },
  { op: 'set_room', args: '{floorId, x, y, category, typology?, label?}', doc: 'Name the enclosed space containing point (x,y). Categories: ' + Object.keys(CATEGORIES).join(', ') },
  { op: 'move', args: '{floorId, ids:[...], dx, dy}', doc: 'Translate elements.' },
  { op: 'set_floor', args: '{floorId, level?, name?, floorType?}', doc: '' },
  { op: 'set_project', args: '{name?, streetSide?:"top"|"bottom"|"left"|"right"}', doc: '' },
];

export class OpError extends Error {}

function floorOf(state, floorId) {
  const f = state.floors.find((x) => x.id === floorId);
  if (!f) throw new OpError('Unknown floorId ' + floorId);
  return f;
}
function findAny(f, id) {
  for (const k of ['walls', 'openings', 'skylights', 'stairs', 'rooms']) {
    const i = f[k].findIndex((x) => x.id === id);
    if (i >= 0) return { key: k, index: i, item: f[k][i] };
  }
  return null;
}

/** Apply one op to state = {project, floors}. Mutates state, returns {changedFloors:Set, changedProject:bool, created?:id}. */
export function applyOp(state, o) {
  const res = { changedFloors: new Set(), changedProject: false, created: null };
  const touch = (f) => res.changedFloors.add(f.id);
  switch (o.op) {
    case 'add_wall': {
      const f = floorOf(state, o.floorId);
      const kind = o.kind === 'partition' ? 'partition' : 'wall';
      const w = { id: o.id || uid('w_'), a: pt(o.a), b: pt(o.b), thickness: r3(o.thickness || (kind === 'partition' ? DEFAULTS.partitionThickness : DEFAULTS.wallThickness)), kind };
      if (dist(w.a, w.b) < 0.01) throw new OpError('Wall too short');
      f.walls.push(w); touch(f); res.created = w.id; break;
    }
    case 'update_wall': {
      const f = floorOf(state, o.floorId);
      const w = f.walls.find((x) => x.id === o.id);
      if (!w) throw new OpError('Unknown wall ' + o.id);
      const oldLen = dist(w.a, w.b);
      if (o.a) w.a = pt(o.a);
      if (o.b) w.b = pt(o.b);
      if (o.thickness) w.thickness = r3(o.thickness);
      if (o.kind) w.kind = o.kind;
      const L = dist(w.a, w.b);
      if (L !== oldLen) for (const op of f.openings) if (op.wallId === w.id) op.offset = r3(Math.min(Math.max(op.offset, op.width / 2), Math.max(L - op.width / 2, op.width / 2)));
      touch(f); break;
    }
    case 'delete': {
      const f = floorOf(state, o.floorId);
      const hit = findAny(f, o.id);
      if (!hit) throw new OpError('Unknown id ' + o.id);
      f[hit.key].splice(hit.index, 1);
      if (hit.key === 'walls') f.openings = f.openings.filter((x) => x.wallId !== o.id);
      touch(f); break;
    }
    case 'add_opening': {
      const f = floorOf(state, o.floorId);
      const w = f.walls.find((x) => x.id === o.wallId);
      if (!w) throw new OpError('Unknown wall ' + o.wallId);
      const kind = o.kind === 'window' ? 'window' : 'door';
      const d = DEFAULTS[kind];
      const width = r3(o.width || d.width);
      const L = dist(w.a, w.b);
      const op = {
        id: o.id || uid('o_'), wallId: w.id, kind, width,
        offset: r3(Math.min(Math.max(o.offset ?? L / 2, width / 2), L - width / 2)),
        thickness: r3(o.thickness || d.thickness), hinge: o.hinge || 'start', swing: o.swing || 'left',
      };
      f.openings.push(op); touch(f); res.created = op.id; break;
    }
    case 'update_opening': {
      const f = floorOf(state, o.floorId);
      const op = f.openings.find((x) => x.id === o.id);
      if (!op) throw new OpError('Unknown opening ' + o.id);
      for (const k of ['offset', 'width', 'thickness']) if (o[k] != null) op[k] = r3(o[k]);
      for (const k of ['hinge', 'swing', 'kind']) if (o[k] != null) op[k] = o[k];
      touch(f); break;
    }
    case 'add_skylight': {
      const f = floorOf(state, o.floorId);
      const s = { id: o.id || uid('s_'), x: r3(o.x), y: r3(o.y), w: r3(o.w || DEFAULTS.skylight.w), h: r3(o.h || DEFAULTS.skylight.h), rot: +o.rot || 0 };
      f.skylights.push(s); touch(f); res.created = s.id; break;
    }
    case 'add_stair': {
      const f = floorOf(state, o.floorId);
      const s = { id: o.id || uid('st_'), x: r3(o.x), y: r3(o.y), w: r3(o.w || DEFAULTS.stair.w), h: r3(o.h || DEFAULTS.stair.h), rot: +o.rot || 0, linkId: o.linkId || uid('L_'), dir: o.dir || 'up' };
      f.stairs.push(s); touch(f); res.created = s.id; break;
    }
    case 'update_item': {
      const f = floorOf(state, o.floorId);
      const hit = findAny(f, o.id);
      if (!hit) throw new OpError('Unknown id ' + o.id);
      const { op: _o, floorId: _f, id: _i, ...fields } = o;
      for (const [k, v] of Object.entries(fields)) {
        if (['x', 'y', 'w', 'h'].includes(k)) hit.item[k] = r3(v);
        else hit.item[k] = v;
      }
      if (hit.key === 'rooms' && fields.category && !(CATEGORIES[fields.category]?.typologies || []).includes(hit.item.typology)) hit.item.typology = fields.typology || (CATEGORIES[fields.category]?.typologies[0] ?? '');
      touch(f); break;
    }
    case 'set_room': {
      const f = floorOf(state, o.floorId);
      const cat = CATEGORIES[o.category] ? o.category : 'other';
      const typ = o.typology && CATEGORIES[cat].typologies.includes(o.typology) ? o.typology : (CATEGORIES[cat].typologies[0] || '');
      let existing = o.id ? f.rooms.find((r) => r.id === o.id) : null;
      if (!existing && o.x != null) {
        // a closed shape holds one room: naming it again updates that room
        let sp = null;
        for (const s of analyzeFloor(f).spaces) if (pointInPolygon({ x: +o.x, y: +o.y }, s.face.poly) && (!sp || s.face.area < sp.face.area)) sp = s;
        if (sp?.room) existing = f.rooms.find((r) => r.id === sp.room.id);
      }
      if (existing) Object.assign(existing, { category: cat, typology: typ, label: o.label ?? existing.label });
      else {
        const r = { id: o.id || uid('r_'), x: r3(o.x), y: r3(o.y), category: cat, typology: typ, label: o.label || '', side: 'auto', nearCommons: 'auto' };
        f.rooms.push(r); res.created = r.id;
      }
      touch(f); break;
    }
    case 'move': {
      const f = floorOf(state, o.floorId);
      const ids = new Set(o.ids || []);
      const d = { x: +o.dx || 0, y: +o.dy || 0 };
      for (const w of f.walls) if (ids.has(w.id)) { w.a = pt(add(w.a, d)); w.b = pt(add(w.b, d)); }
      for (const k of ['skylights', 'stairs', 'rooms']) for (const s of f[k]) if (ids.has(s.id)) { s.x = r3(s.x + d.x); s.y = r3(s.y + d.y); }
      touch(f); break;
    }
    case 'set_floor': {
      const f = floorOf(state, o.floorId);
      if (o.level != null) { const auto = f.name === floorName(f.level); f.level = +o.level; if (auto && o.name == null) f.name = floorName(f.level); }
      if (o.name != null) f.name = String(o.name);
      if (o.floorType != null) f.floorType = o.floorType;
      if (o.background !== undefined) f.background = o.background;
      touch(f); break;
    }
    case 'add_floor': {
      const f = newFloor(state.project.id, +o.level);
      if (o.id) f.id = o.id;
      state.floors.push(f);
      state.project.floorIds = state.floors.map((x) => x.id);
      res.changedProject = true; touch(f); res.created = f.id; break;
    }
    case 'set_project': {
      if (o.name != null) state.project.name = String(o.name);
      if (o.streetSide) state.project.streetSide = o.streetSide;
      res.changedProject = true; break;
    }
    default:
      throw new OpError('Unknown op ' + o.op);
  }
  return res;
}

export function applyOps(state, ops) {
  const out = { changedFloors: new Set(), changedProject: false, created: [] };
  for (const o of ops) {
    const r = applyOp(state, o);
    r.changedFloors.forEach((id) => out.changedFloors.add(id));
    out.changedProject ||= r.changedProject;
    if (r.created) out.created.push(r.created);
  }
  return out;
}

/** Helper used by tools: where on which wall is point p (within tol metres). */
export function wallAt(floor, p, tol) {
  let best = null;
  for (const w of floor.walls) {
    const pr = projectOnSegment(p, w.a, w.b);
    const lim = Math.max(tol, w.thickness / 2 + tol * 0.3);
    if (pr.d < lim && (!best || pr.d < best.d)) best = { wall: w, t: pr.t, d: pr.d, offset: pr.t * dist(w.a, w.b), point: pr.point };
  }
  return best;
}

export function openingGeometry(wall, op) {
  const d = norm(sub(wall.b, wall.a));
  const c = add(wall.a, mul(d, op.offset));
  return { d, c, a: add(c, mul(d, -op.width / 2)), b: add(c, mul(d, op.width / 2)) };
}
