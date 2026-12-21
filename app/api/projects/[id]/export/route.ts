import { NextRequest, NextResponse } from 'next/server';
import { exportMarkdown } from '@/lib/server/plans';

export const runtime = 'nodejs';
type Ctx = { params: Promise<{ id: string }> };

/** ARP export (Rooms + Common areas) as Markdown. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    return new NextResponse(exportMarkdown(id), { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
  } catch (e: any) {
    return new NextResponse(e.message, { status: 404 });
  }
}
