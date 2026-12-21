// ARP export: "Rooms" and "Common areas" tabs of the template, as Markdown and TSV.
import { analyzeFloor, houseSide, nearCommons } from './analysis.js';
import { floorTypeOf } from './schema.js';

export const ROOM_COLUMNS = ['Floor', 'Floor type', 'Under/next to common spaces', 'House side', 'Net Surface (sqm/sq. ft.)', 'Delta to standard room', 'Size', 'Bathroom (Private = shower + sink, with no toilet / Shared = no sink in the room / Sink: sink in the room, shared shower)', ''];

export const COMMON_ROWS = ['Kitchen', 'Dining room', 'Living room', 'Coworking', 'Gym', 'Cinema Room', 'Bar / Leisure room', 'Laundry room', 'Hallway', 'Shared Bathroom + Shared toilet', 'Storage room', 'Total common areas', '', 'Retail space'];

/** Which Common-areas row a room counts in (or null). */
export function commonRow(room) {
  const t = room.typology;
  if (room.category === 'commons') return { Kitchen: 'Kitchen', Dining: 'Dining room', Living: 'Living room', Coworking: 'Coworking', Gym: 'Gym', Cinema: 'Cinema Room', 'Fun room': 'Bar / Leisure room' }[t] || null;
  if (room.category === 'hallway') return 'Hallway';
  if (room.category === 'storage') return 'Storage room';
  if (room.category === 'other') return { Laundry: 'Laundry room', 'Shared bathroom': 'Shared Bathroom + Shared toilet', Retail: 'Retail space' }[t] || null;
  return null;
}

const BATH = { Shared: 'Shared', Sink: 'Sink', Private: 'Private', 'Private + Toilet': 'Private+Toilet', Studio: 'Private+Toilet' };
const fmt = (v) => v.toFixed(2);

export function buildExport(project, floors) {
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  const rooms = [];
  const commons = {};
  sorted.forEach((f, i) => {
    const an = analyzeFloor(f);
    const above = sorted[i + 1] && sorted[i + 1].level === f.level + 1 ? sorted[i + 1] : null;
    const spaces = an.spaces.filter((s) => s.room).sort((a, b) => a.centroid.y - b.centroid.y || a.centroid.x - b.centroid.x);
    for (const s of spaces) {
      const r = s.room;
      if (r.category === 'bedroom') {
        rooms.push({
          Floor: String(f.level), 'Floor type': floorTypeOf(f), near: nearCommons(r, s, f, an, above) ? 'TRUE' : 'FALSE',
          side: houseSide(r, f, project, s), area: s.net.area, bath: BATH[r.typology] || 'Shared', comment: r.typology === 'Studio' ? 'studio' : '', room: r, floor: f,
        });
      } else {
        const row = commonRow(r);
        if (!row) continue;
        commons[row] ||= {};
        commons[row][f.level] = (commons[row][f.level] || 0) + s.net.area;
      }
    }
  });
  // street-side before garden-side within a floor, as in the template
  rooms.sort((a, b) => +a.Floor - +b.Floor || (a.side === b.side ? 0 : a.side === 'Street-side' ? -1 : 1));
  const levels = [];
  const minL = Math.min(-2, ...sorted.map((f) => f.level)), maxL = Math.max(8, ...sorted.map((f) => f.level));
  for (let l = minL; l <= maxL; l++) levels.push(l);
  const totals = {};
  for (const row of COMMON_ROWS.slice(0, 11)) for (const l of levels) if (commons[row]?.[l]) totals[l] = (totals[l] || 0) + commons[row][l];
  commons['Total common areas'] = totals;

  const roomRows = rooms.map((r) => [r.Floor, r['Floor type'], r.near, r.side, fmt(r.area), '', fmt(r.area), r.bath, r.comment]);
  const commonRows = COMMON_ROWS.map((row) => [row, ...levels.map((l) => (row && commons[row]?.[l] ? fmt(commons[row][l]) : ''))]);
  return { roomRows, commonRows, levels, rooms };
}

const mdCell = (s) => String(s).replace(/\|/g, '\\|');
function mdTable(head, rows) {
  return ['| ' + head.map(mdCell).join(' | ') + ' |', '|' + head.map(() => ' --- ').join('|') + '|', ...rows.map((r) => '| ' + r.map(mdCell).join(' | ') + ' |')].join('\n');
}

export function toMarkdown(project, floors) {
  const e = buildExport(project, floors);
  return `## Rooms\n\n${mdTable(ROOM_COLUMNS, e.roomRows)}\n\n## Common areas\n\n${mdTable(['Floor', ...e.levels.map(String)], e.commonRows)}\n`;
}

export function toTSV(project, floors, tab) {
  const e = buildExport(project, floors);
  const rows = tab === 'rooms' ? [ROOM_COLUMNS, ...e.roomRows] : [['Floor', ...e.levels.map(String)], ...e.commonRows];
  return rows.map((r) => r.join('\t')).join('\n');
}
