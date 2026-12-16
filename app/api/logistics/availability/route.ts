import { unauthorized } from '@/lib/auth';
import { readBoundedBody, RequestBodyError } from '@/lib/request-body';
import { authorizedWorkPhone, parseWorkSnapshot, saveWorkSnapshot, workSyncEnabled } from '@/lib/work-availability';

export async function POST(req: Request) {
  if (!workSyncEnabled()) return Response.json({ error: 'Unavailable' }, { status: 404 });
  try {
    if (!await authorizedWorkPhone(req)) return unauthorized();
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return Response.json({ error: 'Use a JSON request body.' }, { status: 415 });
    }
    const text = await readBoundedBody(req, 32_768);
    let data: unknown;
    try { data = JSON.parse(text); } catch { /* Use the same safe error for all bad input. */ }
    const snapshot = parseWorkSnapshot(data);
    if (!snapshot) {
      return Response.json({ error: 'Check capturedAt, the start|end time pairs and ISO 8601 formatting. Use EMPTY for zero events.' }, { status: 400 });
    }
    if (!await saveWorkSnapshot(snapshot)) {
      return Response.json({ error: 'A newer sync exists. Run the shortcut again.' }, { status: 409 });
    }
    return Response.json({ ok: true, blocks: snapshot.blocks.length, syncedAt: new Date(snapshot.captured).toISOString() });
  } catch (error) {
    if (error instanceof RequestBodyError) return Response.json({ error: 'Too many events.' }, { status: 413 });
    return Response.json({ error: 'Sync unconfirmed. Run the shortcut again.' }, { status: 503 });
  }
}
