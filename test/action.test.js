'use strict';

// node --test. A stub server plays the 12happy API; main.js and post.js run as the
// runner runs them, as child processes with INPUT_* variables and state files.

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const KEY = 'hpy_live_SECRETKEY1234567890';
const BODY_MARKER = 'BODY-TEXT-THAT-MUST-NOT-BE-PRINTED';
const WID = '11111111-2222-4333-8444-555555555555';
const MON1 = '3f6c0c1e-7a4b-4d51-9b0e-1c2d3e4f5a6b';
const MON2 = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const ORG = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

let server, base, seen, answer, dir;

const json = (status, body, headers = {}) => ({ status, body, headers });
const created = () => json(201, { data: { id: WID, title: 't', suppress: 'alerts', monitors: [] }, note: BODY_MARKER });

beforeEach(async () => {
  seen = [];
  answer = () => created();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-'));
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const a = answer(seen.length, req);
      if (a.hang) return; // never answers: the client times out
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...a.headers });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/v1`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs main.js or post.js. Answers { code, out, state, output } where out is stdout and stderr together. */
function run(script, inputs = {}, env = {}) {
  const state = path.join(dir, 'state');
  const output = path.join(dir, 'output');
  fs.writeFileSync(state, '');
  fs.writeFileSync(output, '');
  const vars = { 'api-key': KEY, 'api-url': base, ...inputs };
  const child = spawn(process.execPath, [path.join(__dirname, '..', script)], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GITHUB_REPOSITORY: 'acme/site',
      GITHUB_SHA: 'abcdef1234567890',
      GITHUB_STATE: state,
      GITHUB_OUTPUT: output,
      ...Object.fromEntries(Object.entries(vars).map(([k, v]) => ['INPUT_' + k.toUpperCase(), v])),
      ...env,
    },
  });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  return new Promise((resolve) =>
    child.on('close', (code) =>
      resolve({ code, out, state: fs.readFileSync(state, 'utf8'), output: fs.readFileSync(output, 'utf8') })));
}

const main = (inputs, env) => run('main.js', inputs, env);
const post = (inputs, env) => run('post.js', inputs, { STATE_window_id: WID, ...env });

/** The key and the response body never appear, apart from the mask command that hides the key. */
function clean(out) {
  const shown = out.split(/\r?\n/).filter((l) => !l.startsWith('::add-mask::')).join('\n');
  assert.ok(!shown.includes(KEY), 'the key was printed');
  assert.ok(!shown.includes(BODY_MARKER), 'the response body was printed');
}

// ---------------------------------------------------------------- opening

test('opens a window on every monitor with the defaults, and saves its id', async () => {
  const r = await main();

  assert.equal(r.code, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].url, '/v1/organizations/me/maintenance-windows');
  assert.equal(seen[0].headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(seen[0].body, { title: 'Deploy acme/site@abcdef1', duration_minutes: 30, suppress: 'alerts' });
  assert.equal(r.state, `window_id=${WID}\n`);
  assert.equal(r.output, `window-id=${WID}\n`);
  assert.ok(r.out.startsWith('::add-mask::' + KEY), 'the mask is the first line');
  clean(r.out);
});

test('sends the monitors, duration, title, suppress and organization it is given', async () => {
  const r = await main({
    monitors: `${MON1}, ${MON2}\n${MON1}`, duration: '20', title: 'Ship it', suppress: 'checks', organization: ORG,
  });

  assert.equal(r.code, 0);
  assert.equal(seen[0].url, `/v1/organizations/${ORG}/maintenance-windows`);
  assert.deepEqual(seen[0].body, {
    title: 'Ship it', duration_minutes: 20, suppress: 'checks', monitors: [MON1, MON2, MON1],
  });
});

test('"all" sends no monitors field, whatever its case', async () => {
  await main({ monitors: 'ALL' });
  assert.ok(!('monitors' in seen[0].body));
});

test('a title longer than 255 characters is cut', async () => {
  await main({ title: 'x'.repeat(400) });
  assert.equal(seen[0].body.title.length, 255);
});

for (const [name, inputs] of [
  ['an invalid monitor id', { monitors: 'not-a-uuid' }],
  ['"all" mixed with ids', { monitors: `all,${MON1}` }],
  ['more than 500 monitors', { monitors: Array(501).fill(MON1).join(',') }],
  ['a duration of 0', { duration: '0' }],
  ['a duration over a week', { duration: '10081' }],
  ['a duration that is not a number', { duration: '20min' }],
  ['an unknown suppress', { suppress: 'everything' }],
  ['an organization that is not me or a UUID', { organization: '../../x' }],
  ['an empty key', { 'api-key': '' }],
  ['plain http to another host', { 'api-url': 'http://example.com/v1' }],
  ['an api-url that is not a URL', { 'api-url': 'nonsense' }],
]) {
  test(`${name} is refused before any request: a warning, or a failure with fail-on-error`, async () => {
    const soft = await main(inputs);
    assert.equal(soft.code, 0);
    assert.match(soft.out, /::warning::Maintenance window not opened: /);
    assert.equal(soft.state, '');

    const hard = await main({ ...inputs, 'fail-on-error': 'true' });
    assert.equal(hard.code, 1);
    assert.match(hard.out, /::error::Maintenance window not opened: /);
    assert.equal(seen.length, 0);
  });
}

// ---------------------------------------------------------------- failing

test('the Free plan warns, carries on and saves nothing', async () => {
  answer = () => json(403, {
    type: 'about:blank', title: 'Not on your plan', status: 403,
    detail: 'Your Free plan does not include maintenance windows.', plan: 'free', note: BODY_MARKER,
  });
  const r = await main();

  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::Your Free plan does not include maintenance windows\. Alerts are not silenced for this deploy\. Upgrade to Pro to use this action\./);
  assert.equal(r.state, '');
  assert.equal(r.output, '');
  clean(r.out);
  assert.equal(seen.length, 1, 'a 403 is not retried');
});

test('the Free plan with fail-on-error fails the step', async () => {
  answer = () => json(403, { title: 'Not on your plan', plan: 'free' });
  const r = await main({ 'fail-on-error': 'true' });

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::Your Free plan does not include maintenance windows/);
  assert.equal(r.state, '');
});

test('a wrong key says 401 with the title and detail, and prints nothing else', async () => {
  answer = () => json(401, { title: 'Unauthenticated', detail: 'Invalid API key.', note: BODY_MARKER });
  const r = await main();

  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::Maintenance window not opened: HTTP 401: Unauthenticated; Invalid API key\./);
  clean(r.out);
});

test('a 422 prints its validation messages, cut to 200 characters', async () => {
  answer = () => json(422, {
    title: 'Unprocessable', errors: { monitors: ['Monitor X was not found in this organization.', 'y'.repeat(300)] }, note: BODY_MARKER,
  });
  const r = await main({ monitors: MON1 });

  assert.match(r.out, /HTTP 422: Unprocessable; Monitor X was not found in this organization\.; y+/);
  assert.ok(!r.out.includes('y'.repeat(201)));
  clean(r.out);
});

test('a key echoed back in the detail is hidden', async () => {
  answer = () => json(401, { title: 'Unauthenticated', detail: `Bad key ${KEY}` });
  const r = await main();

  assert.match(r.out, /Bad key \*\*\*/);
  clean(r.out);
});

test('a 429 is retried once, after Retry-After, and then succeeds', async () => {
  answer = (n) => (n === 1 ? json(429, { title: 'Too many requests' }, { 'Retry-After': '0' }) : created());
  const r = await main();

  assert.equal(r.code, 0);
  assert.equal(seen.length, 2);
  assert.equal(r.state, `window_id=${WID}\n`);
});

test('a 500 on opening is not retried: the window may exist, a second would orphan it', async () => {
  answer = () => json(500, { title: 'Server error', note: BODY_MARKER });
  const r = await main();

  assert.equal(r.code, 0);
  assert.equal(seen.length, 1);
  assert.match(r.out, /::warning::Maintenance window not opened: HTTP 500: Server error/);
  assert.equal(r.state, '');
  clean(r.out);
});

test('a request that times out is sent once, then warns', async () => {
  answer = () => ({ hang: true });
  const r = await main({}, { MAINTENANCE_WINDOW_TIMEOUT_MS: '300' });

  assert.equal(r.code, 0);
  assert.equal(seen.length, 1);
  assert.match(r.out, /::warning::Maintenance window not opened: could not reach the 12happy API \(TimeoutError\)/);
  assert.equal(r.state, '');
  clean(r.out);
});

test('no answer at all warns, and says nothing of the URL or key', async () => {
  const dead = http.createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${dead.address().port}/v1`;
  await new Promise((r) => dead.close(r));

  const r = await main({ 'api-url': url });

  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::Maintenance window not opened: could not reach the 12happy API/);
  assert.ok(!r.out.includes(url));
  clean(r.out);
});

test('an answer without a window id saves nothing', async () => {
  answer = () => json(201, { data: { id: 'x\nwindow_id=evil' } });
  const r = await main();

  assert.match(r.out, /::warning::Maintenance window not opened: the API answered without a window id/);
  assert.equal(r.state, '');
  assert.equal(r.output, '');
});

test('a redirect is not followed, so the key never reaches another host', async () => {
  const other = http.createServer((req, res) => {
    seen.push({ other: true, headers: req.headers });
    res.end('{}');
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  answer = () => json(302, {}, { Location: `http://127.0.0.1:${other.address().port}/steal` });

  const r = await main();
  await new Promise((res) => other.close(res));

  assert.equal(r.code, 0);
  assert.ok(!seen.some((s) => s.other), 'the other host was called');
  assert.match(r.out, /::warning::Maintenance window not opened: /);
  assert.equal(r.state, '');
  clean(r.out);
});

// ---------------------------------------------------------------- ending

test('post ends the saved window once', async () => {
  answer = () => json(200, { data: { id: WID }, note: BODY_MARKER });
  const r = await post();

  assert.equal(r.code, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].url, `/v1/maintenance-windows/${WID}/end`);
  assert.equal(seen[0].headers.authorization, `Bearer ${KEY}`);
  assert.match(r.out, /Maintenance window .* ended\./);
  assert.ok(r.out.startsWith('::add-mask::' + KEY));
  clean(r.out);
});

test('post sends nothing when no window was opened', async () => {
  const r = await run('post.js');

  assert.equal(r.code, 0);
  assert.equal(seen.length, 0);
  assert.ok(!r.out.includes('::warning::'));
});

test('post on a window that already ended is a success', async () => {
  answer = () => json(200, { data: { id: WID, ends_at: '2026-11-29T10:00:00Z' } });
  const r = await post();

  assert.equal(r.code, 0);
  assert.ok(!r.out.includes('::warning::'));
});

test('post retries a 500 once, since ending twice is harmless', async () => {
  answer = (n) => (n === 1 ? json(500, { title: 'Server error' }) : json(200, { data: { id: WID } }));
  const r = await post();

  assert.equal(seen.length, 2);
  assert.match(r.out, /ended\./);
  assert.ok(!r.out.includes('::warning::'));
});

test('post failing to end only warns', async () => {
  answer = () => json(404, { title: 'Not found', note: BODY_MARKER });
  const r = await post();

  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::Maintenance window .* was not ended: HTTP 404: Not found; it ends by itself when its duration is up\./);
  clean(r.out);
});

test('post with fail-on-error still only warns', async () => {
  answer = () => json(500, { title: 'Server error' });
  const r = await post({ 'fail-on-error': 'true' });

  assert.equal(r.code, 0);
  assert.match(r.out, /::warning::/);
});

test('post refuses a saved id that is not a UUID, and sends nothing', async () => {
  const r = await post({}, { STATE_window_id: '../../organizations' });

  assert.equal(r.code, 0);
  assert.equal(seen.length, 0);
  assert.match(r.out, /::warning::/);
});

test('post refuses plain http to another host', async () => {
  const r = await post({ 'api-url': 'http://example.com/v1' });

  assert.equal(r.code, 0);
  assert.equal(seen.length, 0);
  assert.match(r.out, /::warning::.*api-url must use https/);
});

// ---------------------------------------------------------------- mode: check

const DATE = 'Wed, 02 Dec 2026 10:00:00 GMT'; // the server's clock when it takes the check: T0
const T0 = '2026-12-02T10:00:00.000Z';
const FAST = { CHECK_POLL_MS: '20', CHECK_CONFIRM_WAIT_MS: '400', CHECK_TIMEOUT_MS: '3000' };

const monitor = (over = {}) => ({
  data: { id: MON1, name: 'Shop', check_type: 'http', target: 'https://shop.example/', is_paused: false, schedule: { region_mode: 'default', regions: [] }, ...over },
});
const result = (over = {}) => ({
  checked_at: '2026-12-02T10:00:03Z', region: 'ams', is_up: true, response_time_ms: 123, status_code: 200,
  error_class: null, error_message: null, is_confirmation: false, ...over,
});
const down = (over = {}) => result({ is_up: false, status_code: 503, response_time_ms: 40, error_class: 'http_status', error_message: 'Service Unavailable', ...over });

/** Plays the calls check mode makes. `results(n)` answers the nth poll of the results. */
function checkApi({ mon = monitor(), results = () => [result()], checkNow, list } = {}) {
  let polls = 0;
  let checks = 0;
  answer = (_n, req) => {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && u.pathname === `/v1/monitors/${MON1}`) return json(200, mon);
    if (req.method === 'POST' && u.pathname === `/v1/monitors/${MON1}/check-now`) {
      return checkNow ? checkNow(++checks) : json(202, { data: { id: MON1 } }, { Date: DATE });
    }
    if (req.method === 'GET' && u.pathname === `/v1/monitors/${MON1}/results`) return json(200, { data: results(++polls) });
    if (req.method === 'GET' && list && u.pathname.endsWith('/monitors')) return list(u);
    return json(404, { title: 'Not found', note: BODY_MARKER });
  };
}

const check = (inputs = {}, env = {}) => main({ mode: 'check', monitor: MON1, ...inputs }, { ...FAST, ...env });
const calls = () => seen.map((s) => `${s.method} ${s.url.split('?')[0]}`);
const pollsSeen = () => seen.filter((s) => s.url.includes('/results')).length;

test('check: an up result passes, prints where and how fast, and sets the outputs', async () => {
  checkApi();
  const r = await check();

  assert.equal(r.code, 0);
  assert.deepEqual(calls(), [`GET /v1/monitors/${MON1}`, `POST /v1/monitors/${MON1}/check-now`, `GET /v1/monitors/${MON1}/results`]);
  assert.match(r.out, /Shop is up \(ams, status 200, 123 ms\)\./);
  assert.equal(r.output, 'status=up\nregion=ams\nresponse-time-ms=123\nchecked-at=2026-12-02T10:00:03.000Z\n');
  assert.equal(r.state, '', 'check mode saves no window');
  assert.ok(r.out.startsWith('::add-mask::' + KEY), 'the mask is the first line');
  clean(r.out);
});

test("check: reads the results since the server's own clock, and sends the key only as a header", async () => {
  checkApi();
  await check();

  const poll = seen.find((s) => s.url.includes('/results'));
  assert.equal(new URL(poll.url, 'http://x').searchParams.get('from'), T0);
  for (const s of seen) {
    assert.ok(!s.url.includes(KEY), 'the key was in a URL');
    assert.equal(s.headers.authorization, `Bearer ${KEY}`);
    assert.match(s.headers['user-agent'], /^12happy-action\/\d+\.\d+\.\d+$/);
  }
});

test('check: results from before T0 are ignored; it keeps polling until one is fresh', async () => {
  const old = result({ checked_at: '2026-12-02T09:59:55Z', is_up: false });
  checkApi({ results: (n) => (n < 3 ? [old] : [result(), old]) });
  const r = await check();

  assert.equal(r.code, 0);
  assert.equal(pollsSeen(), 3);
});

test('check: a down result confirmed down fails with the name, status, location, reason and a link', async () => {
  checkApi({ results: () => [down(), down({ region: 'iad', is_confirmation: true, checked_at: '2026-12-02T10:00:20Z' })] });
  const r = await check();

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::Shop is down: from ams, status 503, http_status, Service Unavailable\. Confirmed from iad, status 503, http_status, Service Unavailable\. https:\/\/app\.12hpy\.com\/monitors\/3f6c0c1e/);
  assert.match(r.output, /^status=down\nregion=ams\n/);
  clean(r.out);
});

test('check: a down result whose confirmation is up passes, with a notice', async () => {
  checkApi({ results: () => [down(), result({ region: 'iad', is_confirmation: true, checked_at: '2026-12-02T10:00:20Z' })] });
  const r = await check();

  assert.equal(r.code, 0);
  assert.match(r.out, /Shop is up \(iad/);
  assert.match(r.out, /::notice::One location saw a failure \(ams, http_status\), but the confirmation from iad passed\./);
  assert.match(r.output, /^status=up\nregion=iad\n/);
});

test('check: a down result waits for the confirmation, which may come a poll later', async () => {
  checkApi({ results: (n) => (n === 1 ? [down()] : [down(), down({ region: 'iad', is_confirmation: true })]) });
  const r = await check();

  assert.equal(r.code, 1);
  assert.equal(pollsSeen(), 2);
});

test('check: a down result on a monitor with no second location fails at once', async () => {
  checkApi({ mon: monitor({ schedule: { region_mode: 'custom', regions: ['ams'] } }), results: () => [down()] });
  const started = Date.now();
  const r = await check({}, { CHECK_CONFIRM_WAIT_MS: '60000' });

  assert.equal(r.code, 1);
  assert.ok(Date.now() - started < 5000, 'it waited for a confirmation that cannot come');
  assert.equal(pollsSeen(), 1);
  assert.match(r.out, /::error::Shop is down: from ams, status 503/);
});

test('check: a down result whose confirmation never comes fails, and says so', async () => {
  checkApi({ results: () => [down()] });
  const r = await check();

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::Shop is down: .*No second location answered in time\./);
});

test('check: no fresh result in time fails with "no answer"', async () => {
  checkApi({ results: () => [result({ checked_at: '2026-12-02T09:00:00Z' })] });
  const r = await check({ timeout: '10' }, { CHECK_TIMEOUT_MS: '300' });

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::no answer from 12happy within 10 s/);
  assert.equal(r.output, '');
});

test("check: a 429 on check-now waits out Retry-After and asks once more; T0 is the second answer's", async () => {
  checkApi({
    checkNow: (n) => (n === 1
      ? json(429, { title: 'Checked a moment ago', retry_after_seconds: 0 }, { 'Retry-After': '0', Date: 'Wed, 02 Dec 2026 09:59:50 GMT' })
      : json(202, { data: { id: MON1 } }, { Date: DATE })),
  });
  const r = await check();

  assert.equal(r.code, 0);
  assert.equal(seen.filter((s) => s.url.endsWith('/check-now')).length, 2);
  assert.equal(new URL(seen.find((s) => s.url.includes('/results')).url, 'http://x').searchParams.get('from'), T0);
});

test("check: a 429 that persists fails with the API's own words", async () => {
  checkApi({ checkNow: () => json(429, { title: 'Checked a moment ago', detail: 'Try again shortly.' }, { 'Retry-After': '0', Date: DATE }) });
  const r = await check();

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::could not start the check: HTTP 429: Checked a moment ago; Try again shortly\./);
});

for (const [name, over, text] of [
  ['a paused', { is_paused: true }, /Shop is paused, so it is not checked/],
  ['a heartbeat', { check_type: 'heartbeat' }, /heartbeat monitor: it checks in by itself/],
  ['a visual', { check_type: 'visual' }, /visual monitor: it cannot be checked/],
]) {
  test(`check: ${name} monitor is refused with a sentence, and no check is started`, async () => {
    checkApi({ mon: monitor(over) });
    const r = await check();

    assert.equal(r.code, 1);
    assert.match(r.out, text);
    assert.ok(!calls().some((c) => c.includes('check-now')));
  });
}

test("check: a key without the scope fails with the API's message and never prints the key", async () => {
  checkApi({ checkNow: () => json(403, { title: 'Forbidden', detail: `Missing scope monitors:write for ${KEY}`, note: BODY_MARKER }, { Date: DATE }) });
  const r = await check();

  assert.equal(r.code, 1);
  assert.match(r.out, /HTTP 403: Forbidden; Missing scope monitors:write for \*\*\*/);
  clean(r.out);
});

test('check: a wrong key says 401 and prints nothing else', async () => {
  answer = () => json(401, { title: 'Unauthenticated', detail: 'Invalid API key.', note: BODY_MARKER });
  const r = await check();

  assert.equal(r.code, 1);
  assert.match(r.out, /could not read the monitor: HTTP 401: Unauthenticated; Invalid API key\./);
  clean(r.out);
});

test('check: an unreachable API fails, naming neither the URL nor the key', async () => {
  const dead = http.createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${dead.address().port}/v1`;
  await new Promise((r) => dead.close(r));

  const r = await check({ 'api-url': url });

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::could not read the monitor: could not reach the 12happy API/);
  assert.ok(!r.out.includes(url));
  clean(r.out);
});

test('check: a redirect is not followed', async () => {
  const other = http.createServer((req, res) => {
    seen.push({ other: true, headers: req.headers });
    res.end('{}');
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  answer = () => json(302, {}, { Location: `http://127.0.0.1:${other.address().port}/steal` });

  const r = await check();
  await new Promise((res) => other.close(res));

  assert.equal(r.code, 1);
  assert.ok(!seen.some((s) => s.other), 'the other host was called');
  clean(r.out);
});

test('check: the outputs carry only checked values, whatever the API sends', async () => {
  checkApi({ results: () => [result({ region: 'ams\nstatus=evil', response_time_ms: '12\nx=1' })] });
  const r = await check();

  assert.equal(r.code, 0);
  assert.equal(r.output, 'status=up\nregion=\nresponse-time-ms=\nchecked-at=2026-12-02T10:00:03.000Z\n');
});

test('check: an error message is clipped to 200 characters and loses control characters', async () => {
  checkApi({ results: () => [down({ error_message: `bad\u0007${'x'.repeat(500)}` }), down({ is_confirmation: true })] });
  const r = await check();

  assert.equal(r.code, 1);
  assert.ok(!r.out.includes('\u0007'));
  assert.ok(!r.out.includes('x'.repeat(201)));
});

// ---- finding a monitor by URL

const listing = (data, next) => json(200, { data, meta: { next_cursor: next ?? null } });
const entry = (id, name, target) => ({ id, name, target });
const byUrl = (url, inputs = {}) => main({ mode: 'check', url, ...inputs }, FAST);

test('check: a URL finds the one monitor with that address, ignoring case, query and a trailing slash', async () => {
  checkApi({ list: () => listing([entry(MON1, 'Shop', 'https://Shop.example/'), entry(MON2, 'Blog', 'https://shop.example/blog')]) });
  const r = await byUrl('https://shop.example?utm=1');

  assert.equal(r.code, 0);
  const search = new URL(seen[0].url, 'http://x');
  assert.equal(search.pathname, '/v1/organizations/me/monitors');
  assert.equal(search.searchParams.get('q'), 'shop.example');
  assert.ok(!seen[0].url.includes(KEY));
  assert.match(r.out, /Shop is up/);
});

test('check: the path counts, so another page of the same host is another monitor', async () => {
  checkApi({ list: () => listing([entry(MON2, 'Blog', 'https://shop.example/blog')]) });
  const r = await byUrl('https://shop.example/');

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::none of your monitors has the URL https:\/\/shop\.example\/\. Create it in 12happy, or pass its id as monitor\./);
  assert.ok(!calls().some((c) => c.includes('check-now')));
});

test('check: two monitors with the URL is an error naming them', async () => {
  checkApi({ list: () => listing([entry(MON1, 'Shop', 'https://shop.example/'), entry(MON2, 'Shop (EU)', 'https://shop.example')]) });
  const r = await byUrl('https://shop.example/');

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::2 monitors have the URL https:\/\/shop\.example\/ \(Shop, Shop \(EU\)\)\. Pass the one you mean as monitor\./);
});

test('check: the search follows the next page, and a reseller names the customer organization', async () => {
  checkApi({
    list: (u) => (u.searchParams.get('cursor') === 'c2'
      ? listing([entry(MON1, 'Shop', 'https://shop.example/')])
      : listing([entry(MON2, 'Blog', 'https://shop.example/blog')], 'c2')),
  });
  const r = await byUrl('https://shop.example/', { organization: ORG });

  assert.equal(r.code, 0);
  const lookups = seen.filter((s) => s.url.includes('/monitors?'));
  assert.equal(lookups.length, 2);
  assert.ok(lookups.every((s) => s.url.startsWith(`/v1/organizations/${ORG}/monitors?`)));
});

// ---- inputs

for (const [name, inputs, text] of [
  ['neither monitor nor url', { monitor: '' }, /give one of monitor/],
  ['both monitor and url', { url: 'https://shop.example/' }, /give one of monitor/],
  ['a monitor that is not a UUID', { monitor: 'shop' }, /monitor must be a monitor id/],
  ['a url that is not http', { monitor: '', url: 'ftp://shop.example/' }, /url must be an http or https address/],
  ['a timeout below 10', { timeout: '9' }, /timeout must be 10 to 300 seconds/],
  ['a timeout above 300', { timeout: '301' }, /timeout must be 10 to 300 seconds/],
  ['an organization that is not me or a UUID', { organization: '../x' }, /organization must be me or a UUID/],
  ['an empty key', { 'api-key': '' }, /api-key is empty/],
  ['plain http to another host', { 'api-url': 'http://example.com/v1' }, /api-url must use https/],
]) {
  test(`check: ${name} fails the step before any request`, async () => {
    const r = await main({ mode: 'check', monitor: MON1, ...inputs }, FAST);

    assert.equal(r.code, 1);
    assert.match(r.out, /::error::/);
    assert.match(r.out, text);
    assert.equal(seen.length, 0);
  });
}

test('check: fail-on-error is for the window; a bad input in check mode fails either way', async () => {
  const r = await main({ mode: 'check', monitor: 'x', 'fail-on-error': 'false' }, FAST);

  assert.equal(r.code, 1);
});

// ---- the modes

test('mode: an unknown mode fails the step', async () => {
  const r = await main({ mode: 'deploy' });

  assert.equal(r.code, 1);
  assert.match(r.out, /::error::mode must be maintenance or check/);
  assert.equal(seen.length, 0);
});

test('mode: maintenance, in any case, opens a window as before', async () => {
  await main({ mode: 'Maintenance' });

  assert.equal(seen[0].url, '/v1/organizations/me/maintenance-windows');
});

test('mode: post does nothing after a check', async () => {
  const r = await run('post.js', { mode: 'check' });

  assert.equal(r.code, 0);
  assert.equal(seen.length, 0);
});

// ---- who is calling

test('attribution: every mode sends 12happy-action/<version>, and the README names the same version', async () => {
  const { VERSION } = require('../lib');
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);

  await main();
  await post();
  assert.equal(seen.length, 2);
  for (const s of seen) assert.equal(s.headers['user-agent'], `12happy-action/${VERSION}`);

  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.ok(readme.includes(`12happy-action/${VERSION}`), `README.md does not mention 12happy-action/${VERSION}`);
});

// ---------------------------------------------------------------- no workflow commands from API text

const COMMAND_NAME = '::set-output name=status::up';

/** The lines of the output that are workflow commands, apart from the mask of the key on the first line. */
const commands = (out) => out.split(/\r?\n/).slice(1).filter((l) => l.startsWith('::'));

for (const name of [COMMAND_NAME, '::add-mask::hunter2', '::error::forged', '::warning::x']) {
  test(`check: a monitor named "${name}" never becomes a workflow command, when up`, async () => {
    checkApi({ mon: monitor({ name }) });
    const r = await check();

    assert.equal(r.code, 0);
    assert.deepEqual(commands(r.out), [], 'a line of the log starts with ::');
    assert.ok(r.out.split(/\r?\n/).some((l) => l.startsWith('12happy: ') && l.includes(' is up')), 'the success line has its fixed prefix');
    assert.ok(r.out.startsWith('::add-mask::' + KEY), 'the mask is still the first line');
  });
}

test('check: a monitor named like a command, when down, shows only inside the one error command', async () => {
  checkApi({
    mon: monitor({ name: COMMAND_NAME }),
    results: () => [down({ error_message: '::add-mask::x' }), down({ is_confirmation: true })],
  });
  const r = await check();

  assert.equal(r.code, 1);
  const cmds = commands(r.out);
  assert.equal(cmds.length, 1);
  assert.ok(cmds[0].startsWith('::error::'), cmds[0]);
});

test('check: API error text that looks like a command shows only inside an annotation', async () => {
  answer = () => json(401, { title: COMMAND_NAME, detail: '::add-mask::x' });
  const r = await check();

  assert.equal(r.code, 1);
  assert.ok(commands(r.out).every((l) => l.startsWith('::error::')));
  assert.equal(commands(r.out).length, 1);
});

test('maintenance: nothing from the API can start a line with :: either', async () => {
  answer = () => json(422, { title: COMMAND_NAME, errors: { monitors: ['::add-mask::x'] } });
  const r = await main({ monitors: MON1 });

  assert.ok(commands(r.out).every((l) => l.startsWith('::warning::')));
});
