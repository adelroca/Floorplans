import { NextRequest, NextResponse } from 'next/server';
import * as store from '@/lib/server/db';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string }> };

/** Project + floors. With ?since=<serverTime>, only floors changed after that time (used for live updates). */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const project = store.getProject(id);
  if (!project) return new NextResponse('Not found', { status: 404 });
  const since = Number(req.nextUrl.searchParams.get('since') || 0);
  const serverTime = store.serverTime();
  return NextResponse.json({ project, floors: store.getFloors(id, since), serverTime });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = await req.json();
  if (!body || body.id !== id) return new NextResponse('Project id mismatch', { status: 400 });
  store.putProject(body);
  return new NextResponse(null, { status: 204 });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  store.deleteProject(id);
  return new NextResponse(null, { status: 204 });
}
