'use strict';

// Ends the window main.js opened. Runs when the job ends, also after a failure
// or a cancel. Failing to end is only a warning: `duration` closes it anyway.
// In mode check there is no window and no saved id, so this does nothing.

const key = (process.env['INPUT_API-KEY'] ?? '').trim();
if (key) console.log('::add-mask::' + key);

const { UUID, input, clip, annotate, apiBase, request, problem } = require('./lib');

async function post() {
  const id = process.env.STATE_window_id;
  if (!id) return; // main opened no window: it failed, was skipped, or the plan has none

  try {
    if (!UUID.test(id)) throw new Error('the saved window id is not a UUID');
    if (!key) throw new Error('api-key is empty');
    const base = apiBase(input('api-url', 'https://be.12hpy.com/v1'));

    const r = await request(base, key, 'POST', `/maintenance-windows/${id}/end`, undefined, { idempotent: true });
    if (r.status < 200 || r.status > 299) throw new Error(problem(r, key));
    console.log(`Maintenance window ${id} ended.`);
  } catch (e) {
    annotate('warning', `Maintenance window ${clip(id)} was not ended: ${clip(e.message)}; it ends by itself when its duration is up.`);
  }
}

post();
