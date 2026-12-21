import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from '@/lib/server/db';

export const runtime = 'nodejs';

const ALLOWED = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
const MAX = 50 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof Blob)) return new NextResponse('No file', { status: 400 });
  if (!ALLOWED.includes(file.type)) return new NextResponse('Unsupported file type', { status: 415 });
  if (file.size > MAX) return new NextResponse('File too large', { status: 413 });
  const id = crypto.randomUUID();
  await fs.writeFile(path.join(store.UPLOAD_DIR, id), Buffer.from(await file.arrayBuffer()));
  store.addAsset(id, file.type, (file as File).name || 'upload', file.size);
  return NextResponse.json({ id, url: `/api/assets/${id}` });
}
