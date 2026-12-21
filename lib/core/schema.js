// Data model of a floorplan project. Plain JSON, versioned, storage-agnostic.
// Units: metres. Coordinates: x to the right, y down (as seen on the plan).
//
// Project (meta document)
//   { id, name, schemaVersion, createdAt, updatedAt, streetSide: 'top'|'bottom'|'left'|'right',
//     floorIds: [floorId...], sources: [{assetId, url, name, kind, pages}] }
// Floor (one document per floor)
//   { id, projectId, level, name, floorType: 'auto'|'Basement'|'Ground'|'Upper floors'|'Under roof',
//     background: { assetId, url, widthPx, heightPx, pxPerM, x, y, opacity, visible, sourcePage } | null,
//     walls:     [{ id, a:{x,y}, b:{x,y}, thickness, kind:'wall'|'partition' }],
//     openings:  [{ id, wallId, kind:'door'|'window', offset, width, thickness, hinge:'start'|'end', swing:'left'|'right' }],
//     skylights: [{ id, x, y, w, h, rot }],
//     stairs:    [{ id, x, y, w, h, rot, linkId, dir:'up'|'down' }],
//     rooms:     [{ id, x, y, category, typology, label, side:'auto'|'Street-side'|'Garden-side', nearCommons:'auto'|true|false }] }

export const SCHEMA_VERSION = 1;

export const CATEGORIES = {
  bedroom: { label: 'Bedroom', color: '#f5a9c4', typologies: ['Shared', 'Sink', 'Private', 'Private + Toilet', 'Studio'] },
  hallway: { label: 'Hallway', color: '#f6d860', typologies: [] },
  commons: { label: 'Commons', color: '#8fc3ee', typologies: ['Kitchen', 'Living', 'Dining', 'Gym', 'Coworking', 'Fun room', 'Cinema'] },
  garden: { label: 'Garden', color: '#9bd58f', typologies: [] },
  storage: { label: 'Storage / Bins / Technical', color: '#d8b994', typologies: ['Storage', 'Bins', 'Technical'] },
  other: { label: 'Other', color: '#c9c9c9', typologies: ['Other', 'Laundry', 'Shared bathroom', 'Retail'] },
};
export const CATEGORY_KEYS = ['bedroom', 'hallway', 'commons', 'garden', 'storage', 'other'];

export const FLOOR_TYPES = ['Basement', 'Ground', 'Upper floors', 'Under roof'];

export const DEFAULTS = {
  wallThickness: 0.2,
  partitionThickness: 0.1,
  door: { width: 0.9, thickness: 0.05 },
  window: { width: 1.2, thickness: 0.08 },
  skylight: { w: 0.78, h: 0.98 },
  stair: { w: 1.0, h: 3.0 },
};

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

export function newProject(name) {
  const now = new Date().toISOString();
  return { id: uid('p_'), name: name || 'Untitled project', schemaVersion: SCHEMA_VERSION, createdAt: now, updatedAt: now, streetSide: 'bottom', floorIds: [], sources: [] };
}

export function newFloor(projectId, level) {
  return {
    id: uid('f_'), projectId, level, name: floorName(level), floorType: 'auto', background: null,
    walls: [], openings: [], skylights: [], stairs: [], rooms: [],
  };
}

export function floorName(level) {
  if (level === 0) return 'Ground floor';
  if (level < 0) return `Basement ${level}`;
  return `Floor ${level}`;
}

/** Resolved floor type for export. */
export function floorTypeOf(floor) {
  if (floor.floorType && floor.floorType !== 'auto') return floor.floorType;
  if (floor.level < 0) return 'Basement';
  if (floor.level === 0) return 'Ground';
  return 'Upper floors';
}

/** Bring older / partial documents up to the current schema. */
export function migrateFloor(f) {
  const o = { ...f };
  for (const k of ['walls', 'openings', 'skylights', 'stairs', 'rooms']) o[k] = Array.isArray(o[k]) ? o[k].map((x) => ({ ...x })) : [];
  if (o.floorType == null) o.floorType = 'auto';
  if (o.background === undefined) o.background = null;
  if (o.name == null) o.name = floorName(o.level || 0);
  return o;
}
export function migrateProject(p) {
  return { streetSide: 'bottom', floorIds: [], sources: [], ...p, schemaVersion: SCHEMA_VERSION };
}

export const roomColor = (room) => (CATEGORIES[room.category] || CATEGORIES.other).color;
export function roomTitle(room) {
  const c = CATEGORIES[room.category] || CATEGORIES.other;
  if (room.label) return room.label;
  if (room.category === 'commons' || room.category === 'other' || room.category === 'storage') return room.typology || c.label;
  if (room.category === 'bedroom') return 'Bedroom' + (room.typology ? ' · ' + room.typology : '');
  return c.label;
}
