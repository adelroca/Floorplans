import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as store from '@/lib/server/db';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const a = store.getAsset(id);
  if (!a) return new NextResponse('Not found', { status: 404 });
  const buf = await fs.readFile(path.join(store.UPLOAD_DIR, a.id));
  return new NextResponse(buf, { headers: { 'content-type': a.mime, 'cache-control': 'private, max-age=31536000, immutable' } });
}
