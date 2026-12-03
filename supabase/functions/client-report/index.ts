// client-report — receives "questionnaire submission failed" reports from the site's own Worker
// (/api/report), stores them without personal data, and emails the technical admin (at most once an
// hour) so a lost lead is noticed the same day. Callable only by the Worker (x-proxy-key = PROXY_KEY).
import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import nodemailer from 'npm:nodemailer@6.9.16';

const env = (k: string) => Deno.env.get(k) ?? '';
const TZ = 'Asia/Jerusalem';
const KINDS = new Set(['submit_failed', 'proxy_upstream_failed']);
const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : null);

function timingSafeEqual(a: string, b: string) {
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 });
  if (!timingSafeEqual(req.headers.get('x-proxy-key') ?? '', env('PROXY_KEY'))) return new Response('forbidden', { status: 403 });

  let p: Record<string, unknown>;
  try { p = await req.json(); } catch { return new Response('bad_json', { status: 400 }); }
  const kind = String(p.kind ?? '');
  if (!KINDS.has(kind)) return new Response('bad_kind', { status: 400 });

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const ipHash = await sha256(env('IP_HASH_SALT') + (req.headers.get('x-client-ip') ?? ''));

  // flood guard: at most 20 reports per visitor per hour
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const { count: mine } = await db.from('client_reports').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gte('at', hourAgo);
  if ((mine ?? 0) >= 20) return new Response(JSON.stringify({ ok: true, stored: false }), { headers: { 'Content-Type': 'application/json' } });

  const { count: recent } = await db.from('client_reports').select('id', { count: 'exact', head: true }).gte('at', hourAgo);
  const row = { kind, code: clip(p.code, 60), stage: clip(p.stage, 30), browser: clip(p.browser, 60), online: typeof p.online === 'boolean' ? p.online : null, ip_hash: ipHash };
  await db.from('client_reports').insert(row);

  // email the technical admin, at most once an hour
  if (!recent) {
    try {
      const { data: admin } = await db.from('profiles').select('id').eq('role', 'tech_admin').limit(1).maybeSingle();
      const { data: u } = admin ? await db.auth.admin.getUserById(admin.id) : { data: null };
      const to = u?.user?.email;
      if (to) {
        const when = new Date().toLocaleString('he-IL', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
        const what = kind === 'submit_failed' ? 'הורה ניסה לשלוח את שאלון ההתאמה והשליחה נכשלה בדפדפן שלו.' : 'השרת של האתר לא הצליח להעביר שאלון למערכת.';
        const html = `<div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#23201c;text-align:right">
<h2 style="font-weight:500;margin:0 0 8px">שליחת שאלון נכשלה</h2>
<p style="margin:0 0 12px">${what}</p>
<ul style="margin:0 0 12px;padding-inline-start:18px;color:#6b6157">
<li>מתי: ${when}</li><li>קוד: ${row.code ?? '—'}</li><li>שלב: ${row.stage ?? '—'}</li><li>דפדפן: ${row.browser ?? '—'}</li><li>מחובר לרשת: ${row.online === null ? '—' : row.online ? 'כן' : 'לא'}</li>
</ul>
<p style="margin:0 0 12px">להורה הוצע לשלוח את הפרטים לקורל בוואטסאפ, אז ייתכן שהפנייה תגיע לשם. אין כאן פרטים אישיים.</p>
<p style="margin:0;color:#6b6157;font-size:13px">מייל אחד לכל היותר בשעה. הפירוט המלא בטבלה client_reports.</p></div>`;
        const transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: env('SMTP_USER'), pass: env('SMTP_PASSWORD') } });
        await transport.sendMail({ from: { name: 'קורל כהן - מערכת ניהול', address: env('SMTP_USER') }, to, subject: 'התראה: שליחת שאלון נכשלה באתר', html });
      }
    } catch { console.error('report_mail_failed'); }
  }
  return new Response(JSON.stringify({ ok: true, stored: true }), { headers: { 'Content-Type': 'application/json' } });
});
