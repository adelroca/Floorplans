// "Ask Claude" inside the tool. Claude gets the same operations as the UI (ops.js).
// When the tool is hosted, these exact tools become the MCP server's tools.
import { OP_SPECS } from './core/ops.js';
import { analyzeFloor } from './core/analysis.js';
import { roomTitle } from './core/schema.js';

const r2 = (v) => Math.round(v * 100) / 100;

export function floorSummary(state, floor) {
  const an = analyzeFloor(floor);
  return {
    project: { name: state.project.name, streetSide: state.project.streetSide },
    floors: state.floors.map((f) => ({ id: f.id, level: f.level, name: f.name })),
    floor: {
      id: floor.id, level: floor.level, name: floor.name,
      walls: floor.walls.map((w) => ({ id: w.id, a: w.a, b: w.b, thickness: w.thickness, kind: w.kind })),
      openings: floor.openings,
      skylights: floor.skylights, stairs: floor.stairs,
      rooms: floor.rooms.map((r) => ({ ...r, title: roomTitle(r) })),
      spaces: an.spaces.map((s) => ({ roomId: s.room?.id || null, netArea: r2(s.net.area), centroid: { x: r2(s.centroid.x), y: r2(s.centroid.y) } })),
    },
  };
}

export async function askClaude(sample, app, prompt, onText) {
  const tools = [
    {
      name: 'get_plan',
      description: 'Return the current floor as JSON (metres, y down) with walls, openings, stairs, skylights, rooms and computed spaces with net areas. Optionally pass floorId to read another floor.',
      inputSchema: { type: 'object', properties: { floorId: { type: 'string' } } },
      execute: (inp) => floorSummary(app.state, app.state.floors.find((f) => f.id === inp?.floorId) || app.floor),
    },
    {
      name: 'apply_ops',
      description: 'Apply a list of edit operations atomically (one undo step). Operations:\n' + OP_SPECS.map((s) => `- ${s.op} ${s.args} ${s.doc}`).join('\n'),
      inputSchema: { type: 'object', properties: { ops: { type: 'array', items: { type: 'object' } } }, required: ['ops'] },
      execute: (inp) => {
        const res = app.commit(inp.ops, { label: 'Claude' });
        if (res.error) throw new Error(res.error);
        return { ok: true, created: res.created };
      },
    },
  ];
  const system = `You edit 2D floorplans in Cohabs' floorplan tool. Units are metres, x right, y down. Standard wall 0.20 m, partition 0.10 m, door 0.90 m.
Always call get_plan first, then apply_ops with precise coordinates. Walls join when endpoints coincide or lie on another wall. A room is named by set_room with a point inside the closed shape.
Current floor id: ${app.floor.id}. Answer the user in one or two short English sentences describing what you changed.`;
  const res = await sample([{ role: 'user', content: system + '\n\nRequest: ' + prompt }], { tools, onText, modelTier: 'complex', cache: false });
  return res.text;
}
