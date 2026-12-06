import { isBetaDeployment } from './beta-deployment';

// Vercel supplies this header from the connection. Only trust it on Vercel
// production, and require an exact address rather than a forwarded IP list.
export function isKioskHomeNetwork(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production' || process.env.VERCEL !== '1' || process.env.VERCEL_ENV !== 'production'
    || isBetaDeployment() || process.env.HOME_CONSOLE_GROCERY_DEVELOPMENT === '1') return false;

  const clientIp = normalizeAddress(req.headers.get('x-vercel-forwarded-for') ?? '');
  return clientIp !== null && (process.env.KIOSK_HOME_NETWORK_IPS ?? '').split(',')
    .some(address => normalizeAddress(address.trim()) === clientIp);
}

function normalizeAddress(address: string): string | null {
  if (/^(?:[1-9]\d{0,2}|0)(?:\.(?:[1-9]\d{0,2}|0)){3}$/.test(address)) {
    const parts = address.split('.').map(Number);
    const [first, second] = parts;
    if (parts.some(part => part > 255) || first === 0 || first === 10 || first === 127 || first >= 224
      || (first === 100 && second >= 64 && second <= 127) || (first === 169 && second === 254)
      || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)) return null;
    return address;
  }
  // Global unicast IPv6 addresses may use different equivalent spellings.
  if (!/^[23][\da-f]{3}:[\da-f:]+$/i.test(address)) return null;
  try { return new URL(`https://[${address}]/`).hostname; }
  catch { return null; }
}
