'use strict';

// mode: check. One check right after a deploy; the step fails when the monitor is down.
//
// Reads and writes only through the 12happy API, so no endpoint was added for it:
//   POST /monitors/{id}/check-now, then GET /monitors/{id}/results?from=<T0>,
// where T0 is the server's own clock (the Date header of the check-now answer), not
// the runner's, so a result from before the deploy ended is never taken as the answer.
// Down only when the confirmation check from a second location also fails.

const fs = require('node:fs');
const { UUID, input, clip, annotate, apiBase, request, problem, sleep } = require('./lib');

const CONSOLE = 'https://app.12hpy.com/monitors/';
// The engine asks a second location to confirm a failure within about 20 s.
const CONFIRM_WAIT_MS = Number(process.env.CHECK_CONFIRM_WAIT_MS) || 25000;
const POLL_MS = Number(process.env.CHECK_POLL_MS) || 3000;
const TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS) || 0; // these three variables are for the tests

/** An error whose message is the whole explanation. */
const fail = (msg) => new Error(msg);

/** scheme, host and path of a URL, lower-case host, no trailing slash; null when it is not a URL. */
function normalise(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function options() {
  const base = apiBase(input('api-url', 'https://be.12hpy.com/v1'));

  const timeout = input('timeout', '60');
  if (!/^\d+$/.test(timeout) || +timeout < 10 || +timeout > 300) throw fail('timeout must be 10 to 300 seconds');

  const organization = input('organization', 'me');
  if (organization !== 'me' && !UUID.test(organization)) throw fail('organization must be me or a UUID');

  const monitor = input('monitor');
  const url = input('url');
  if (!monitor === !url) throw fail('give one of monitor (a monitor id) or url (the address of one of your monitors)');
  if (monitor && !UUID.test(monitor)) throw fail('monitor must be a monitor id (a UUID)');
  if (url && !normalise(url)) throw fail('url must be an http or https address');

  return { base, organization, timeout: +timeout, monitor, url };
}

/** The monitor id: given, or the one monitor in the organization whose URL matches. */
async function resolve(o, key) {
  if (o.monitor) return o.monitor;

  const want = normalise(o.url);
  const host = new URL(o.url).hostname;
  const matches = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const q = `q=${encodeURIComponent(host)}&per_page=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const r = await request(o.base, key, 'GET', `/organizations/${o.organization}/monitors?${q}`, undefined, { idempotent: true });
    if (r.status !== 200) throw fail(`could not look up the monitor: ${problem(r, key)}`);
    for (const m of Array.isArray(r.json?.data) ? r.json.data : []) {
      if (typeof m?.target === 'string' && normalise(m.target) === want && UUID.test(m.id)) matches.push(m);
    }
    cursor = typeof r.json?.meta?.next_cursor === 'string' ? r.json.meta.next_cursor : '';
    if (!cursor) break;
  }

  if (matches.length === 0) throw fail(`none of your monitors has the URL ${clip(o.url)}. Create it in 12happy, or pass its id as monitor.`);
  if (matches.length > 1) {
    throw fail(`${matches.length} monitors have the URL ${clip(o.url)} (${matches.slice(0, 5).map((m) => clip(m.name)).join(', ')}). Pass the one you mean as monitor.`);
  }
  return matches[0].id;
}

/** Why the message is what it is: the monitor, the status, where it failed and the error, and where to look. */
function describeDown(name, id, first, confirm) {
  const parts = (r) => [
    r.region && `from ${clip(r.region)}`,
    r.status_code != null && `status ${clip(r.status_code)}`,
    r.error_class && clip(r.error_class),
    r.error_message && clip(r.error_message),
  ].filter(Boolean).join(', ');
  const second = confirm ? ` Confirmed ${parts(confirm)}.` : '';
  return `${clip(name)} is down: ${parts(first)}.${second} ${CONSOLE}${id}`;
}

/** The verdict from the results since T0. Polls until there is one; throws when there is none in time. */
async function verdict(o, key, id, t0, deadline, secondLocation) {
  const from = encodeURIComponent(new Date(t0).toISOString());
  let first = null;
  let confirmBy = 0;

  for (;;) {
    const r = await request(o.base, key, 'GET', `/monitors/${id}/results?from=${from}&limit=50`, undefined, { idempotent: true });
    if (r.status !== 200) throw fail(`could not read the check result: ${problem(r, key)}`);

    const fresh = (Array.isArray(r.json?.data) ? r.json.data : [])
      .filter((x) => x && typeof x === 'object' && Date.parse(x.checked_at) >= t0)
      .sort((a, b) => Date.parse(a.checked_at) - Date.parse(b.checked_at));
    const checks = fresh.filter((x) => !x.is_confirmation);

    const up = checks.find((x) => x.is_up === true);
    if (up) return { up: true, result: up };

    if (checks.length) {
      first ??= checks[0];
      const confirm = fresh.find((x) => x.is_confirmation);
      if (confirm) return confirm.is_up === true ? { up: true, result: confirm, saw: first } : { up: false, result: first, confirm };
      if (!secondLocation) return { up: false, result: first };
      confirmBy ||= Math.min(Date.now() + CONFIRM_WAIT_MS, deadline);
      if (Date.now() >= confirmBy) return { up: false, result: first, unconfirmed: true };
    } else if (Date.now() >= deadline) {
      throw fail(`no answer from 12happy within ${o.timeout} s`);
    }

    await sleep(Math.max(0, Math.min(POLL_MS, (first ? confirmBy : deadline) - Date.now())));
  }
}

/** Values the runner is given as step outputs: checked here, so API text cannot add lines to the file. */
function writeOutputs(status, r) {
  if (!process.env.GITHUB_OUTPUT) return;
  const region = typeof r.region === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(r.region) ? r.region : '';
  const ms = Number.isInteger(r.response_time_ms) ? r.response_time_ms : '';
  const at = Number.isNaN(Date.parse(r.checked_at)) ? '' : new Date(r.checked_at).toISOString();
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${status}\nregion=${region}\nresponse-time-ms=${ms}\nchecked-at=${at}\n`);
}

async function run(key) {
  try {
    if (!key) throw fail('api-key is empty');
    const o = options();
    const deadline = Date.now() + (TIMEOUT_MS || o.timeout * 1000);
    const id = await resolve(o, key);

    const m = await request(o.base, key, 'GET', `/monitors/${id}`, undefined, { idempotent: true });
    if (m.status !== 200) throw fail(`could not read the monitor: ${problem(m, key)}`);
    const mon = m.json?.data ?? {};
    const name = typeof mon.name === 'string' ? mon.name : id;
    if (mon.is_paused) throw fail(`${clip(name)} is paused, so it is not checked. Resume it in 12happy first.`);
    if (mon.check_type === 'heartbeat') throw fail(`${clip(name)} is a heartbeat monitor: it checks in by itself, so there is nothing to check right now.`);
    if (mon.check_type === 'visual') throw fail(`${clip(name)} is a visual monitor: it cannot be checked right now.`);

    // A custom list of fewer than two locations has nobody to confirm; every other mode asks a second one.
    const sched = mon.schedule ?? {};
    const secondLocation = !(sched.region_mode === 'custom' && (sched.regions?.length ?? 0) < 2);

    // 202 schedules the check. A 429 (checked in the last 10 s) is waited out once by request().
    const c = await request(o.base, key, 'POST', `/monitors/${id}/check-now`, undefined, { idempotent: true });
    if (c.status !== 202 && c.status !== 200) throw fail(`could not start the check: ${problem(c, key)}`);
    const t0 = Date.parse(c.date ?? '') || Date.now();

    const v = await verdict(o, key, id, t0, deadline, secondLocation);
    const r = v.result;
    writeOutputs(v.up ? 'up' : 'down', r);

    if (!v.up) {
      const why = v.unconfirmed ? ' No second location answered in time.' : '';
      throw fail(describeDown(name, id, r, v.confirm) + why);
    }
    const where = [r.region && clip(r.region), r.status_code != null && `status ${clip(r.status_code)}`, Number.isInteger(r.response_time_ms) && `${r.response_time_ms} ms`].filter(Boolean).join(', ');
    console.log(`${clip(name)} is up${where ? ` (${where})` : ''}.`);
    if (v.saw) annotate('notice', `One location saw a failure (${clip(v.saw.region)}, ${clip(v.saw.error_class ?? 'error')}), but the confirmation from ${clip(v.result.region)} passed.`);
  } catch (e) {
    annotate('error', clip(key ? String(e.message).split(key).join('***') : String(e.message)));
    process.exitCode = 1;
  }
}

module.exports = { run, normalise };
