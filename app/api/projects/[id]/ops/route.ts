import { NextRequest, NextResponse } from 'next/server';
import { applyAndSave, describeFloor, loadState } from '@/lib/server/plans';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string }> };

/** GET ?floorId= : plan description. POST {ops:[...]} : apply edit operations (see lib/core/ops.js). */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const state = loadState(id);
  if (!state) return new NextResponse('Not found', { status: 404 });
  return NextResponse.json(describeFloor(state, req.nextUrl.searchParams.get('floorId') || undefined));
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const { ops } = await req.json();
  try {
    return NextResponse.json(applyAndSave(id, Array.isArray(ops) ? ops : []));
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
