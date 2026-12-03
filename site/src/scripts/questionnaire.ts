const STORAGE_KEY = 'cc-questionnaire-v1';

const MSG = {
  required: 'נשמח לתשובה כאן',
  phone: 'נראה שמספר הטלפון לא מלא',
  email: 'כתובת הדוא״ל לא תקינה',
  consent: 'יש לאשר את ההצהרה כדי לשלוח',
  send: 'השליחה לא עברה, כנראה בגלל בעיית חיבור או סינון אינטרנט. התשובות שמורות. אפשר לנסות שוב, או לשלוח לי את הפרטים בוואטסאפ בלחיצה אחת:',
  notConnected: 'זו גרסת תצוגה: השליחה עדיין לא מחוברת למערכת. התשובות שמורות במכשיר.',
  captcha: 'האימות האוטומטי מפני ספאם לא הושלם. המתינו רגע ונסו שוב.',
  rate: 'נשלחו מכאן כמה פניות בזמן קצר. נסו שוב בעוד שעה, או כתבו לי בוואטסאפ.',
  invalid: 'נראה שאחד השדות לא תקין. בדקו את התשובות ונסו שוב.',
};

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
};
declare global { interface Window { turnstile?: TurnstileApi } }

let turnstileLoading: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!turnstileLoading) {
    turnstileLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { turnstileLoading = null; reject(new Error('turnstile')); };
      document.head.appendChild(s);
    });
  }
  return turnstileLoading;
}

type Ctl = HTMLInputElement | HTMLTextAreaElement;

const safeStorage = {
  get(): Record<string, string> {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'); } catch { return {}; }
  },
  set(v: Record<string, string>) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)); } catch { /* private mode */ }
  },
  clear() {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  },
};

function validate(el: Ctl): string {
  if (el instanceof HTMLInputElement && el.type === 'checkbox') return el.checked ? '' : MSG.consent;
  const v = el.value.trim();
  if (el.required && !v) return MSG.required;
  if (!v) return '';
  if (el.type === 'tel' && v.replace(/\D/g, '').length < 9) return MSG.phone;
  if (el.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return MSG.email;
  return '';
}

function showError(el: Ctl, msg: string) {
  const err = document.getElementById(`${el.id}-err`);
  if (err) err.textContent = msg;
  el.setAttribute('aria-invalid', msg ? 'true' : 'false');
}

export function initQuestionnaire() {
  const form = document.querySelector<HTMLFormElement>('[data-qform]');
  if (!form) return;
  const steps = Array.from(form.querySelectorAll<HTMLFieldSetElement>('[data-q-step]'));
  const prev = form.querySelector<HTMLButtonElement>('[data-q-prev]')!;
  const next = form.querySelector<HTMLButtonElement>('[data-q-next]')!;
  const submit = form.querySelector<HTMLButtonElement>('[data-q-submit]')!;
  const bar = form.querySelector<HTMLElement>('[data-q-bar]')!;
  const count = form.querySelector<HTMLElement>('[data-q-count]')!;
  const status = form.querySelector<HTMLElement>('[data-q-status]')!;
  const done = document.querySelector<HTMLElement>('[data-q-done]')!;
  const endpoint = form.dataset.endpoint ?? '';
  // Same-origin relay first (works where content filters block the database host); direct as fallback.
  const relay = '/api/submit';
  const fallbackBox = form.querySelector<HTMLElement>('[data-q-fallback]');
  const fallbackLink = form.querySelector<HTMLAnchorElement>('[data-q-fallback-link]');

  /** Tell us a submission failed (no personal data). Same-origin beacon, never blocks the UI. */
  const reportFailure = (code: string, stage: string) => {
    try {
      const body = JSON.stringify({ code, stage, online: navigator.onLine });
      const ok = navigator.sendBeacon?.('/api/report', new Blob([body], { type: 'application/json' }));
      if (!ok) fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    } catch { /* ignore */ }
  };
  const showWhatsAppFallback = () => {
    if (!fallbackBox || !fallbackLink) return;
    const val = (n: string) => (form.querySelector<HTMLInputElement>(`[name="${n}"]`)?.value ?? '').trim();
    const text = `היי קורל, מילאתי את שאלון ההתאמה באתר אבל השליחה לא עברה.\nשם: ${val('parent_name')}\nטלפון: ${val('phone')}`;
    fallbackLink.href = `https://wa.me/972544277875?text=${encodeURIComponent(text)}`;
    fallbackBox.hidden = false;
  };
  /** POST to the relay; on network error or a missing/failed relay, try the function directly. */
  const send = async (payload: Record<string, unknown>): Promise<{ res: Response; stage: string }> => {
    const opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
    try {
      const res = await fetch(relay, opts);
      if (![404, 405, 502, 503, 504].includes(res.status)) return { res, stage: 'same_origin' };
    } catch { /* fall through to direct */ }
    return { res: await fetch(endpoint, opts), stage: 'direct' };
  };
  const tsBox = form.querySelector<HTMLElement>('[data-q-turnstile]');
  let tsWidget: string | null = null;
  let current = 0;

  const ensureTurnstile = async () => {
    if (!tsBox || tsWidget !== null || !tsBox.dataset.sitekey) return;
    try {
      await loadTurnstile();
      tsWidget = window.turnstile!.render(tsBox, { sitekey: tsBox.dataset.sitekey, language: 'he', theme: 'light', size: 'flexible' });
    } catch { /* network/CSP issue: server will reject without a token and we show a message */ }
  };
  // Load the anti-spam widget only once the visitor starts the questionnaire.
  form.addEventListener('focusin', () => { loadTurnstile().catch(() => {}); }, { once: true });

  const controls = () => Array.from(form.querySelectorAll<Ctl>('input[name]:not([name="website"]), textarea[name]'));

  // restore
  const saved = safeStorage.get();
  controls().forEach((el) => {
    const v = saved[el.name];
    if (v === undefined) return;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = v === '1';
    else el.value = v;
  });

  form.addEventListener('input', (e) => {
    const el = e.target as Ctl;
    if (!el.name || el.name === 'website') return;
    const data = safeStorage.get();
    data[el.name] = el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value;
    safeStorage.set(data);
    if (el.getAttribute('aria-invalid') === 'true') showError(el, validate(el));
  });

  const render = () => {
    steps.forEach((s, i) => (s.hidden = i !== current));
    prev.hidden = current === 0;
    const last = current === steps.length - 1;
    next.hidden = last;
    submit.hidden = !last;
    if (last) ensureTurnstile();
    bar.style.width = `${((current + 1) / steps.length) * 100}%`;
    count.textContent = `שלב ${current + 1} מתוך ${steps.length}`;
  };

  const validateStep = (i: number) => {
    const els = Array.from(steps[i].querySelectorAll<Ctl>('input[name], textarea[name]'));
    let firstBad: Ctl | null = null;
    els.forEach((el) => {
      const msg = validate(el);
      showError(el, msg);
      if (msg && !firstBad) firstBad = el;
    });
    if (firstBad) (firstBad as Ctl).focus();
    return !firstBad;
  };

  const go = (i: number) => {
    current = i;
    render();
    steps[current].querySelector<HTMLElement>('legend')?.setAttribute('tabindex', '-1');
    steps[current].querySelector<HTMLElement>('legend')?.focus();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  next.addEventListener('click', () => { if (validateStep(current)) go(current + 1); });
  prev.addEventListener('click', () => go(current - 1));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    status.textContent = '';
    for (let i = 0; i < steps.length; i++) {
      if (!validateStep(i)) { go(i); validateStep(i); return; }
    }
    if (!endpoint) { status.textContent = MSG.notConnected; return; }

    const payload: Record<string, string | boolean> = {};
    controls().forEach((el) => {
      payload[el.name] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value.trim();
    });
    payload.website = (form.querySelector<HTMLInputElement>('input[name="website"]')?.value ?? '');
    const token = form.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')?.value;
    if (token) payload.turnstile_token = token;

    submit.disabled = true;
    submit.textContent = 'שולח…';
    if (fallbackBox) fallbackBox.hidden = true;
    let stage = 'same_origin';
    try {
      const sent = await send(payload);
      stage = sent.stage;
      const res = sent.res;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const err = new Error(body?.error ?? String(res.status));
        throw err;
      }
      safeStorage.clear();
      form.hidden = true;
      done.hidden = false;
      done.focus();
    } catch (e) {
      const raw = (e as Error).message;
      const code = e instanceof TypeError ? 'network' : raw;
      status.textContent = code === 'captcha' ? MSG.captcha : code === 'rate_limited' ? MSG.rate : code === 'invalid' ? MSG.invalid : MSG.send;
      // Anything but a fixable field error: offer WhatsApp and tell us, so no lead is lost silently.
      if (code !== 'invalid') { showWhatsAppFallback(); reportFailure(code, stage); }
      if (tsWidget !== null) window.turnstile?.reset(tsWidget);
    } finally {
      submit.disabled = false;
      submit.textContent = 'שליחת השאלון';
    }
  });

  render();
}
