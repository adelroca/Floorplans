import { NextResponse } from 'next/server';
import * as store from '@/lib/server/db';

export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json(store.listProjects());
}
