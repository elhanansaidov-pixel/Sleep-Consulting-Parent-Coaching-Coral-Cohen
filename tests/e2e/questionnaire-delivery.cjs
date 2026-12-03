// Questionnaire delivery under three network conditions (phone size). Real Turnstile gives headless
// browsers no token, so the server answers "captcha" — that still proves the request REACHED the
// server. Nothing is created. Usage: node tests/e2e/questionnaire-delivery.cjs <screenshot-dir>
//  1. normal network          → sent via same-origin /api/submit, server answers
//  2. *.supabase.co blocked    → still reaches the server through /api/submit (content-filter case)
//  3. everything blocked       → WhatsApp fallback with name+phone only, and a failure report beacon
const { chromium, devices } = require('playwright');
const ORIGIN = process.env.ORIGIN || 'https://preview-coral-cohen-sleep.coral-cohen-site.workers.dev';
const out = process.argv[2];
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fail++; };

async function fillAndSubmit(p) {
  await p.goto(`${ORIGIN}/?v=${Date.now()}#questionnaire`, { waitUntil: 'load' });
  await p.waitForTimeout(600);
  const fill = (id, v) => p.fill('#q-' + id, v);
  const step = async () => { await p.click('[data-q-next]'); await p.waitForTimeout(300); };
  await fill('parent_name', 'הורה בדיקה'); await fill('phone', '050-000-0001'); await fill('child_age', 'שנה'); await step();
  await fill('main_difficulty', 'תשובה רגישה לבדיקה'); await fill('current_routine', 'x'); await fill('tried_so_far', 'x'); await step();
  await fill('desired_change', 'x'); await fill('medical_info', 'x'); await fill('both_parents', 'x'); await step();
  await fill('process_understanding', 'x'); await fill('anything_else', 'x'); await step();
  await p.check('#q-consent'); await fill('full_name', 'הורה בדיקה');
  await p.click('[data-q-submit]');
  await p.waitForTimeout(4000);
}

(async () => {
  const b = await chromium.launch();
  const ctxFor = () => b.newContext({ ...devices['Pixel 7'] });

  // 1. normal
  {
    const ctx = await ctxFor(); const p = await ctx.newPage();
    const seen = [];
    p.on('response', async (r) => { if (/\/api\/submit|submit-lead/.test(r.url()) && r.request().method() === 'POST') seen.push(`${new URL(r.url()).host}${new URL(r.url()).pathname} → ${r.status()} ${await r.text().catch(() => '')}`); });
    await fillAndSubmit(p);
    check(seen.some((s) => s.includes('/api/submit') && s.includes('captcha')), `normal: reached the server via the site's own address (${seen.join(' | ')})`);
    await ctx.close();
  }
  // 2. supabase blocked (content filter)
  {
    const ctx = await ctxFor(); const p = await ctx.newPage();
    await p.route(/supabase\.co/, (r) => r.abort('blockedbyclient'));
    const seen = [];
    p.on('response', async (r) => { if (r.url().includes('/api/submit')) seen.push(`${r.status()} ${await r.text().catch(() => '')}`); });
    await fillAndSubmit(p);
    check(seen.some((s) => s.includes('captcha')), `filtered internet: still reached the server (${seen.join(' | ')})`);
    await ctx.close();
  }
  // 3. everything blocked → fallback + report
  {
    const ctx = await ctxFor(); const p = await ctx.newPage();
    const reports = [];
    await p.route(/supabase\.co|\/api\/submit/, (r) => r.abort('connectionrefused'));
    await p.route('**/api/report', async (r) => { reports.push(r.request().postData()); await r.fulfill({ status: 204 }); });
    await fillAndSubmit(p);
    const visible = await p.isVisible('[data-q-fallback]');
    const href = await p.getAttribute('[data-q-fallback-link]', 'href');
    const text = decodeURIComponent((href || '').split('text=')[1] || '');
    check(visible && href?.startsWith('https://wa.me/972544277875'), 'all blocked: WhatsApp button shown');
    check(text.includes('הורה בדיקה') && text.includes('050-000-0001') && !text.includes('תשובה רגישה'), 'WhatsApp message has name + phone only, no answers');
    check(reports.length === 1 && !/הורה|050|רגישה/.test(reports[0]) && reports[0].includes('network'), `failure report sent without personal data (${reports[0]})`);
    check((await p.textContent('[data-q-status]')).includes('השליחה לא עברה'), 'clear message shown to the parent');
    await p.locator('[data-q-fallback]').scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${out}/delivery-fallback.png` });
    await ctx.close();
  }
  await b.close();
  console.log(fail ? `${fail} FAILED` : 'ALL PASSED');
  process.exit(fail ? 1 : 0);
})();
