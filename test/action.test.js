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
