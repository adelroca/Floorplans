// Server-side plan operations shared by the REST API and the MCP endpoint.
// They run the exact same ops/export code as the browser editor.
import { applyOps, OP_SPECS } from '../core/ops.js';
import { migrateProject, migrateFloor, roomTitle } from '../core/schema.js';
import { analyzeFloor } from '../core/analysis.js';
import { toMarkdown } from '../core/export.js';
import * as store from './db';

export { OP_SPECS };

export function loadState(projectId: string) {
  const p = store.getProject(projectId);
  if (!p) return null;
  const floors = store.getFloors(projectId).map(migrateFloor).sort((a: any, b: any) => a.level - b.level);
  return { project: migrateProject(p), floors };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Compact description of a floor for Claude: geometry + computed spaces with net areas. */
export function describeFloor(state: any, floorId?: string) {
  const floor = state.floors.find((f: any) => f.id === floorId) ?? state.floors.find((f: any) => f.level === 0) ?? state.floors[0];
  if (!floor) return { project: state.project, floors: [] };
  const an = analyzeFloor(floor);
  return {
    project: { id: state.project.id, name: state.project.name, streetSide: state.project.streetSide },
    floors: state.floors.map((f: any) => ({ id: f.id, level: f.level, name: f.name })),
    floor: {
      id: floor.id, level: floor.level, name: floor.name,
      walls: floor.walls, openings: floor.openings, skylights: floor.skylights, stairs: floor.stairs,
      rooms: floor.rooms.map((r: any) => ({ ...r, title: roomTitle(r) })),
      spaces: an.spaces.map((s: any) => ({ roomId: s.room?.id ?? null, netArea: r2(s.net.area), centroid: { x: r2(s.centroid.x), y: r2(s.centroid.y) } })),
    },
  };
}

/** Apply ops atomically and persist the floors/project that changed. */
export function applyAndSave(projectId: string, ops: any[]) {
  const state = loadState(projectId);
  if (!state) throw new Error('Unknown project ' + projectId);
  const res = applyOps(state, ops); // throws OpError on invalid op: nothing is saved
  for (const id of res.changedFloors) {
    const f = state.floors.find((x: any) => x.id === id);
    if (f) store.putFloor(f);
  }
  state.project.updatedAt = new Date().toISOString();
  state.project.floorIds = state.floors.map((f: any) => f.id);
  store.putProject(state.project);
  return { created: res.created, changedFloors: [...res.changedFloors] };
}

export function exportMarkdown(projectId: string) {
  const state = loadState(projectId);
  if (!state) throw new Error('Unknown project ' + projectId);
  return toMarkdown(state.project, state.floors);
}
