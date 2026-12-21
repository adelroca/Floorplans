// Minimal MCP server (Streamable HTTP transport, stateless, JSON responses).
// Lets Claude (Claude Code, Claude Desktop, ...) read and edit floorplans with the
// same operations as the editor. Add it with:  claude mcp add --transport http floorplans http://localhost:3000/api/mcp
// If MCP_TOKEN is set, clients must send "Authorization: Bearer <MCP_TOKEN>".
import { NextRequest, NextResponse } from 'next/server';
import * as store from '@/lib/server/db';
import { applyAndSave, describeFloor, exportMarkdown, loadState, OP_SPECS } from '@/lib/server/plans';

export const runtime = 'nodejs';

const PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'list_projects',
    description: 'List floorplan projects (id, name, floors).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_plan',
    description: 'Read one floor of a project: walls, openings, stairs, skylights, rooms and computed spaces with net areas. Units are metres, x right, y down. Without floorId, returns the ground floor.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, floorId: { type: 'string' } }, required: ['projectId'] },
  },
  {
    name: 'apply_ops',
    description:
      'Apply edit operations atomically (all or nothing). Standard wall 0.20 m, partition 0.10 m, door 0.90 m. Walls join when endpoints coincide or lie on another wall; set_room names the closed shape containing (x,y). Operations:\n' +
      OP_SPECS.map((s: any) => `- ${s.op} ${s.args} ${s.doc}`).join('\n'),
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, ops: { type: 'array', items: { type: 'object' } } },
      required: ['projectId', 'ops'],
    },
  },
  {
    name: 'export_arp',
    description: 'ARP export of a project as Markdown: Rooms tab (bedrooms, lowest floor first) and Common areas tab (m² per floor).',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] },
  },
];

function callTool(name: string, args: any) {
  switch (name) {
    case 'list_projects':
      return store.listProjects().map((p: any) => ({ id: p.id, name: p.name, floors: (p.floorIds || []).length, updatedAt: p.updatedAt }));
    case 'get_plan': {
      const state = loadState(String(args?.projectId));
      if (!state) throw new Error('Unknown project');
      return describeFloor(state, args?.floorId);
    }
    case 'apply_ops':
      return applyAndSave(String(args?.projectId), Array.isArray(args?.ops) ? args.ops : []);
    case 'export_arp':
      return exportMarkdown(String(args?.projectId));
    default:
      throw new Error('Unknown tool ' + name);
  }
}

function handle(msg: any) {
  const { id, method, params } = msg ?? {};
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params?.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'floorplans', version: '0.1.0' } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS });
    case 'tools/call':
      try {
        const out = callTool(params?.name, params?.arguments);
        return ok({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] });
      } catch (e: any) {
        return ok({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true });
      }
    default:
      if (id === undefined) return null; // notification
      return fail(-32601, 'Method not found: ' + method);
  }
}

export async function POST(req: NextRequest) {
  const token = process.env.MCP_TOKEN;
  if (token && req.headers.get('authorization') !== `Bearer ${token}`) return new NextResponse('Unauthorized', { status: 401 });
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
  }
  const msgs = Array.isArray(body) ? body : [body];
  const out = msgs.map(handle).filter(Boolean);
  if (!out.length) return new NextResponse(null, { status: 202 });
  return NextResponse.json(Array.isArray(body) ? out : out[0]);
}

export async function GET() {
  return new NextResponse('Method not allowed', { status: 405 });
}
