import type { NextRequest } from 'next/server';
import { requireKioskRequest } from '@/lib/kiosk-auth';
import { pairWorkPhone, workSyncEnabled } from '@/lib/work-availability';

export async function POST(req: NextRequest) {
  if (!workSyncEnabled()) return Response.json({ error: 'Unavailable' }, { status: 404 });
  const denied = requireKioskRequest(req, true);
  if (denied) return denied;
  try {
    return Response.json({ key: await pairWorkPhone() }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return Response.json({ error: 'Could not confirm pairing.' }, { status: 503 });
  }
}
