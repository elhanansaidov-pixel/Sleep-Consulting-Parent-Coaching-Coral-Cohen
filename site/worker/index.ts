/**
 * The site's Worker. Static files are served by the assets binding; only /api/* runs this code.
 *  - POST /api/submit → relays the questionnaire to the submit-lead function from the site's own
 *    address, so content filters that block *.supabase.co (and cross-origin requests) don't lose leads.
 *  - POST /api/report → relays "submission failed" reports (no personal data) to client-report.
 * The real visitor IP is passed in x-client-ip together with PROXY_KEY (a Worker secret), so the
 * function's per-visitor rate limit keeps working.
 */
interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  PROXY_KEY?: string;
}
type Ctx = { waitUntil(p: Promise<unknown>): void };

const FN = 'https://fvkeawbtwbqcvtbqjwem.supabase.co/functions/v1/';
const MAX_BODY = 64_000;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });

function relayHeaders(req: Request, env: Env): Record<string, string> {
  const url = new URL(req.url);
  return {
    'Content-Type': 'application/json',
    Origin: req.headers.get('Origin') ?? url.origin,
    'x-proxy-key': env.PROXY_KEY ?? '',
    'x-client-ip': req.headers.get('cf-connecting-ip') ?? '',
  };
}

async function readBody(req: Request): Promise<string | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BODY) return null;
  const text = await req.text();
  return text.length > MAX_BODY ? null : text;
}

function browserFamily(ua: string): string {
  const app = /Instagram/i.test(ua) ? 'Instagram in-app' : /FBAN|FBAV/i.test(ua) ? 'Facebook in-app' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome/i.test(ua) ? 'Chrome' : /Firefox|FxiOS/i.test(ua) ? 'Firefox' : /Safari/i.test(ua) ? 'Safari' : 'other';
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : '';
  return `${app}${os ? ' ' + os : ''}`.slice(0, 60);
}

async function report(env: Env, req: Request, body: Record<string, unknown>) {
  try {
    await fetch(FN + 'client-report', { method: 'POST', headers: relayHeaders(req, env), body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  } catch { /* nothing more we can do */ }
}

async function submit(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const body = await readBody(req);
  if (body === null) return json(413, { error: 'too_large' });
  try {
    const up = await fetch(FN + 'submit-lead', { method: 'POST', headers: relayHeaders(req, env), body, signal: AbortSignal.timeout(25_000) });
    const text = await up.text();
    if (up.status >= 500) ctx.waitUntil(report(env, req, { kind: 'proxy_upstream_failed', code: String(up.status), stage: 'worker', browser: browserFamily(req.headers.get('user-agent') ?? '') }));
    return new Response(text, { status: up.status, headers: { 'Content-Type': 'application/json', ...SECURITY_HEADERS } });
  } catch (e) {
    const code = (e as Error)?.name === 'TimeoutError' ? 'upstream_timeout' : 'upstream_unreachable';
    ctx.waitUntil(report(env, req, { kind: 'proxy_upstream_failed', code, stage: 'worker', browser: browserFamily(req.headers.get('user-agent') ?? '') }));
    return json(502, { error: 'upstream' });
  }
}

async function clientReport(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const body = await readBody(req);
  if (body === null || body.length > 2_000) return json(413, { error: 'too_large' });
  let p: Record<string, unknown>;
  try { p = JSON.parse(body); } catch { return json(400, { error: 'bad_json' }); }
  ctx.waitUntil(report(env, req, {
    kind: 'submit_failed', code: String(p.code ?? '').slice(0, 60), stage: String(p.stage ?? '').slice(0, 30),
    online: typeof p.online === 'boolean' ? p.online : null, browser: browserFamily(req.headers.get('user-agent') ?? ''),
  }));
  return new Response(null, { status: 204, headers: SECURITY_HEADERS });
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === '/api/submit') return submit(req, env, ctx);
    if (pathname === '/api/report') return clientReport(req, env, ctx);
    if (pathname.startsWith('/api/')) return json(404, { error: 'not_found' });
    return env.ASSETS.fetch(req);
  },
};
