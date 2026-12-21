import { NextRequest, NextResponse } from 'next/server';
import * as store from '@/lib/server/db';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string; floorId: string }> };

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id, floorId } = await params;
  const body = await req.json();
  if (!body || body.id !== floorId || body.projectId !== id) return new NextResponse('Floor id mismatch', { status: 400 });
  store.putFloor(body);
  return new NextResponse(null, { status: 204 });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { floorId } = await params;
  store.deleteFloor(floorId);
  return new NextResponse(null, { status: 204 });
}
