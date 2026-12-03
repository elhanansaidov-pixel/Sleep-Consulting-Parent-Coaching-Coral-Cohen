// Questionnaire dry run on any origin (default: production), phone + desktop: fills every step like a
// parent and clicks submit, but ABORTS the request to submit-lead so nothing is created. Reports whether
// the browser actually tried to send, page errors, console errors, and what the parent would see.
// Usage: node tests/e2e/questionnaire-dryrun.cjs <screenshot-dir>
const { chromium, devices } = require('playwright');
const ORIGIN = process.env.ORIGIN || 'https://coral-cohen-sleep.coral-cohen-site.workers.dev';
const out = process.argv[2];

async function run(b, label, ctxOpts) {
  const ctx = await b.newContext(ctxOpts);
  const p = await ctx.newPage();
  const log = { sent: 0, preflight: 0, pageErrors: [], console: [], blocked: [] };
  p.on('pageerror', (e) => log.pageErrors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') log.console.push(m.text().slice(0, 160)); });
  p.on('requestfailed', (r) => { if (!r.url().includes('submit-lead')) log.blocked.push(r.url().slice(0, 90) + ' ' + r.failure()?.errorText); });
  await p.route('**/functions/v1/submit-lead', (route) => {
    if (route.request().method() === 'POST') log.sent++; else log.preflight++;
    return route.abort();
  });
  await p.goto(`${ORIGIN}/?v=${Date.now()}#questionnaire`, { waitUntil: 'load' });
  await p.waitForTimeout(800);
  const fill = (id, v) => p.fill('#q-' + id, v);
  const step = async () => { await p.click('[data-q-next]'); await p.waitForTimeout(400); };
  await fill('parent_name', 'בדיקה'); await fill('phone', '050-000-0001'); await fill('child_age', 'שנה'); await step();
  await fill('main_difficulty', 'בדיקה'); await fill('current_routine', 'בדיקה'); await fill('tried_so_far', 'בדיקה'); await step();
  await fill('desired_change', 'בדיקה'); await fill('medical_info', 'אין'); await fill('both_parents', 'כן'); await step();
  await fill('process_understanding', 'כן'); await fill('anything_else', 'אין'); await step();
  await p.check('#q-consent'); await fill('full_name', 'בדיקה');
  await p.waitForTimeout(4000);
  const submitVisible = await p.isVisible('[data-q-submit]');
  await p.screenshot({ path: `${out}/dry-${label}-before.png` });
  await p.click('[data-q-submit]').catch((e) => log.pageErrors.push('click: ' + e.message.split('\n')[0]));
  await p.waitForTimeout(3000);
  const status = (await p.textContent('[data-q-status]').catch(() => '')) || '';
  await p.screenshot({ path: `${out}/dry-${label}-after.png` });
  console.log(`[${label}] submit button visible: ${submitVisible} | browser tried to send: ${log.sent > 0} (POST ${log.sent}, preflight ${log.preflight}) | message shown: "${status.trim()}"`);
  if (log.pageErrors.length) console.log(`[${label}] page errors: ${log.pageErrors.join(' | ')}`);
  if (log.console.length) console.log(`[${label}] console errors: ${log.console.slice(0, 5).join(' | ')}`);
  if (log.blocked.length) console.log(`[${label}] failed requests: ${log.blocked.slice(0, 5).join(' | ')}`);
  await ctx.close();
}

(async () => {
  const b = await chromium.launch();
  await run(b, 'iphone', { ...devices['iPhone 13'] });
  await run(b, 'android', { ...devices['Pixel 7'] });
  await run(b, 'desktop', { viewport: { width: 1366, height: 900 } });
  await b.close();
})().catch((e) => { console.error('FAIL', e.message.split('\n')[0]); process.exit(1); });
