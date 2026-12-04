'use strict';

// Shared by main.js (open the window), post.js (end it) and check.js. No dependencies.

// Sent as the User-Agent, which is how 12happy counts organizations that use the action.
// Kept in step with the release and the README (a test fails if they differ).
const VERSION = '1.1.0';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An action input. The runner sets INPUT_<NAME> (upper case, hyphens kept). */
const input = (name, fallback = '') => (process.env['INPUT_' + name.toUpperCase()] ?? '').trim() || fallback;

/** One line, no control characters, at most 200 characters. */
const clip = (s) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200);

/**
 * A plain log line. It always starts with a fixed prefix, so a line can never start with "::":
 * a monitor name or an API text such as "::set-output name=status::up" must not become a
 * workflow command in the customer's log. Only annotate() and the add-mask line write commands.
 */
const log = (msg) => console.log(`12happy: ${clip(msg)}`);

/** A workflow command: ::warning::text. The data part is escaped as the runner expects. */
const annotate = (level, msg) =>
  console.log(`::${level}::${String(msg).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);

/** https only; plain http only for a machine's own loopback (the tests). No trailing slash. */
function apiBase(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('api-url is not a valid URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('api-url must use https');
  return raw.replace(/\/+$/, '');
}

// Errors that mean the request never reached the server: nothing was created, so a retry is safe.
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One API call. Retries once on a 429 (Retry-After, at most 10 s), a 5xx or a
 * network error, but only when `idempotent`. A call that creates something is
 * retried only when the server certainly did not see it (a 429, or a connection
 * refused or an unresolvable name): after a timeout or a 5xx the window may
 * exist, and a second one would orphan it. Never follows a redirect, so the key cannot reach another
 * host. Answers { status, json, date } (date is the server's clock) and never throws; status 0 is "no answer".
 */
async function request(base, key, method, path, body, { idempotent = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    let json = null;
    try {
      res = await fetch(base + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(Number(process.env.MAINTENANCE_WINDOW_TIMEOUT_MS) || 15000), // the variable is for the tests
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          'User-Agent': `12happy-action/${VERSION}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      json = await res.json().catch(() => null);
    } catch (e) {
      const net = e?.cause?.code ?? e?.name ?? 'error';
      if (attempt || !(idempotent || NEVER_SENT.has(net))) return { status: 0, json: null, net };
      await sleep(1000);
      continue;
    }
    if (!attempt && (res.status === 429 || (idempotent && res.status >= 500))) {
      const wait = res.status === 429 ? Number(res.headers.get('retry-after')) : 1;
      await sleep(Math.min(Math.max(Number.isFinite(wait) ? wait : 1, 0), 10) * 1000);
      continue;
    }
    return { status: res.status, json, date: res.headers.get('date') };
  }
}

/**
 * What to print about a failed call: the status, title and detail, and for a
 * 422 the validation messages. Nothing else from the body, ever.
 */
function problem(r, key) {
  if (!r.status) return `could not reach the 12happy API (${clip(r.net)})`;
  const j = r.json && typeof r.json === 'object' ? r.json : {};
  const errors = r.status === 422 && j.errors && typeof j.errors === 'object' ? Object.values(j.errors).flat() : [];
  const say = [j.title, j.detail, ...errors]
    .filter((s) => typeof s === 'string' && s)
    .slice(0, 6)
    .map((s) => clip(key ? s.split(key).join('***') : s));
  return `HTTP ${r.status}${say.length ? ': ' + say.join('; ') : ''}`;
}

module.exports = { VERSION, UUID, input, clip, annotate, log, apiBase, request, problem, sleep };
