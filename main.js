'use strict';

// mode maintenance (the default): opens the maintenance window; post.js ends it when the job ends.
// mode check: one check of a monitor, see check.js.

const key = (process.env['INPUT_API-KEY'] ?? '').trim();
if (key) console.log('::add-mask::' + key);

const fs = require('node:fs');
const { UUID, input, clip, annotate, apiBase, request, problem } = require('./lib');

const FREE = 'Your Free plan does not include maintenance windows. Alerts are not silenced for this deploy. Upgrade to Pro to use this action.';

const failOnError = input('fail-on-error', 'false').toLowerCase() === 'true';

/** A start failure warns and the deploy goes on, unless fail-on-error asks for the step to fail. */
function stop(msg) {
  annotate(failOnError ? 'error' : 'warning', msg);
  process.exitCode = failOnError ? 1 : 0;
}

/** Everything the window needs from the inputs, or an Error saying which one is wrong. */
function options() {
  if (!key) throw new Error('api-key is empty');
  const base = apiBase(input('api-url', 'https://be.12hpy.com/v1'));

  const duration = input('duration', '30');
  if (!/^\d+$/.test(duration) || +duration < 1 || +duration > 10080) throw new Error('duration must be 1 to 10080 minutes');

  const suppress = input('suppress', 'alerts');
  if (suppress !== 'alerts' && suppress !== 'checks') throw new Error('suppress must be alerts or checks');

  const organization = input('organization', 'me');
  if (organization !== 'me' && !UUID.test(organization)) throw new Error('organization must be me or a UUID');

  const list = input('monitors', 'all');
  const ids = list.toLowerCase() === 'all' ? [] : list.split(/[\s,]+/).filter(Boolean);
  if (ids.length > 500) throw new Error('monitors takes at most 500 ids');
  if (ids.some((id) => !UUID.test(id))) throw new Error('monitors must be all, or monitor UUIDs separated by commas, spaces or new lines');

  const sha = (process.env.GITHUB_SHA ?? '').slice(0, 7);
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const title = input('title', ['Deploy', repo && sha ? `${repo}@${sha}` : repo || sha].filter(Boolean).join(' ')).slice(0, 255);

  return {
    base,
    organization,
    duration: +duration,
    body: { title, duration_minutes: +duration, suppress, ...(ids.length ? { monitors: ids } : {}) },
  };
}

async function main() {
  let o;
  try {
    o = options();
  } catch (e) {
    return stop(`Maintenance window not opened: ${clip(e.message)}`);
  }

  const r = await request(o.base, key, 'POST', `/organizations/${o.organization}/maintenance-windows`, o.body);
  const id = r.json?.data?.id;

  if (r.status === 403 && r.json?.plan === 'free') return stop(FREE);
  if (r.status < 200 || r.status > 299) return stop(`Maintenance window not opened: ${problem(r, key)}`);
  // Only a UUID reaches the state and output files, so API text cannot inject lines into them.
  if (typeof id !== 'string' || !UUID.test(id)) return stop('Maintenance window not opened: the API answered without a window id.');

  if (process.env.GITHUB_STATE) fs.appendFileSync(process.env.GITHUB_STATE, `window_id=${id}\n`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `window-id=${id}\n`);
  console.log(`Maintenance window ${id} is open for up to ${o.duration} min. It ends when this job ends.`);
}

const mode = input('mode', 'maintenance').toLowerCase();
if (mode === 'check') require('./check').run(key);
else if (mode === 'maintenance') main();
else {
  annotate('error', 'mode must be maintenance or check');
  process.exitCode = 1;
}
