import { NextResponse, type NextRequest } from 'next/server';
import { readBoundedBody } from '@/lib/request-body';
import { safeEqual } from '@/lib/auth';
import { isBetaDeployment, isPublicHostedBeta } from '@/lib/beta-deployment';
import { kioskCookieName } from '@/lib/kiosk-cookie';
import { isKioskHomeNetwork } from '@/lib/kiosk-home-network';

export const dynamic = 'force-dynamic';

const privateHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

function form(issue?: 'key' | 'cookie') {
  const beta = isBetaDeployment();
  const title = beta ? 'Unlock Beta kitchen' : 'Unlock Home Console';
  const label = beta ? 'Beta device key' : 'Family device key';
  let message = '';
  if (issue === 'key') message = beta ? 'That key did not unlock the Beta kitchen.' : 'That key did not match. Paste the current family device key and try again.';
  if (issue === 'cookie') message = 'The app did not return its login cookie. Allow cookies in this app, then try again.';
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
    <style>body{font:18px system-ui;color:#322922;background:#faf9f5;margin:0}main{max-width:25rem;margin:12vh auto;padding:2rem}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;padding:.9rem;margin:.6rem 0 1.2rem;border-radius:.65rem;font:inherit}button{border:0;background:#a63822;color:white;font-weight:bold}</style>
    <main><h1>${title}</h1><form method="post" action="/unlock"><label for="key">${label}</label>
    <input id="key" name="key" type="password" required autocomplete="current-password" autocapitalize="none" spellcheck="false" maxlength="${beta ? 256 : 320}">
    ${message ? `<p role="alert">${message}</p>` : ''}
    <button>Unlock this device</button></form></main></html>`, {
    status: issue ? 401 : 200,
    headers: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'same-origin', 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" },
  });
}

function unavailable() {
  if (process.env.NODE_ENV !== 'production') return new Response(null, { status: 404 });
  if (!process.env.KIOSK_ACCESS_TOKEN) return new Response('Device access is unavailable.', { status: 503, headers: privateHeaders });
}

export function GET(req: NextRequest) {
  const blocked = unavailable();
  if (blocked) return blocked;
  if (!isBetaDeployment()) {
    const saved = req.cookies.get(kioskCookieName())?.value;
    if ((saved && safeEqual(saved, process.env.KIOSK_ACCESS_TOKEN!)) || isKioskHomeNetwork(req)) {
      return NextResponse.redirect(new URL('/', req.url), { status: 303, headers: privateHeaders });
    }
    if (req.nextUrl.searchParams.get('verify') === '1') return form('cookie');
    if (req.nextUrl.searchParams.get('invalid') === '1') return form('key');
  }
  return form();
}

export async function POST(req: NextRequest) {
  const blocked = unavailable();
  if (blocked) return blocked;
  if (req.headers.get('origin') !== req.nextUrl.origin) return new Response(null, { status: 403 });
  if (!req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return form('key');
  let key: string | null;
  try { key = new URLSearchParams(await readBoundedBody(req, 1024)).get('key'); }
  catch { return form('key'); }
  const token = process.env.KIOSK_ACCESS_TOKEN!;
  if (!key) return form('key');
  const beta = isBetaDeployment();
  if (!beta && !safeEqual(key, token)) key = key.trim().replace(/^KIOSK_ACCESS_TOKEN\s*=\s*/, '');
  if (key.length > 256 || !safeEqual(key, token)) return form('key');
  let destination = '/unlock?verify=1';
  if (beta) destination = isPublicHostedBeta() ? '/beta/groceries' : '/beta';
  const response = NextResponse.redirect(new URL(destination, req.url), { status: 303, headers: privateHeaders });
  response.cookies.set(kioskCookieName(), token, {
    secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 86400,
  });
  return response;
}
