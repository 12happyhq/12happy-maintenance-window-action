# 12happy Maintenance Window

<a href="https://www.producthunt.com/posts/12happy?utm_source=badge-featured&utm_medium=badge&ref=github-readme" target="_blank"><img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1359880&theme=light" alt="12happy - Featured on Product Hunt" width="250" height="54" /></a>

Two things for a deploy job, with [12happy](https://12hpy.com):

- **Maintenance** (the default): silence 12happy alerts while you deploy. The action
  opens a maintenance window when the job starts and ends it when the job ends, also
  when the job fails or is cancelled. No alert goes out and no incident opens for the
  monitors in the window while you restart things.
- **Check**: after the deploy, run one check of a monitor and fail the job if it is down.

Maintenance windows are on the **Pro and Agency** plans. A check works on every plan.

A window also covers [visual monitors](https://www.12hpy.com/visual-monitoring) (Pro and Agency). A visual monitor takes screenshots of a page on a schedule, compares them with a reference screenshot, and alerts you when the page is blank or changed more than the limit you set. It sends no alert during the window; if the page still looks different afterwards, the alert goes out after the window ends.

## Check a monitor after the deploy

```yaml
- run: ./deploy.sh
- uses: 12happyhq/12happy-maintenance-window-action@v1
  with:
    mode: check
    api-key: ${{ secrets.HAPPY_API_KEY }}
    url: https://example.com/     # or monitor: <the monitor's id>
```

It asks 12happy to check the monitor now, then waits for that check (up to `timeout`
seconds, 60 by default). It reads the answer from 12happy's API only: the action
never contacts your site itself.

- **Up** passes the step and prints where it was checked and how long it took.
- **Down** fails the step with the monitor's name, the status code, the location, the
  error and a link to the monitor in the console.
- A single location seeing a failure is not enough. 12happy asks a second location to
  confirm, and the step fails only when that one fails too. If the confirmation passes,
  the step passes with a notice. A monitor with a custom list of fewer than two
  locations has no one to confirm, so its failure counts at once.
- `url` must match exactly one of the organization's monitors, on scheme, host and path
  (not the query, and a trailing slash does not matter). If none or several match, the
  step fails and says which. Use `monitor` to name one.
- A paused, heartbeat or visual monitor cannot be checked this way: the step fails and says why.
- There is no retry loop. A check that was started within the last ten seconds is
  waited out once, so the answer is always from after your deploy.
- Check mode always fails the step on a problem, an unreachable 12happy included. Put
  `continue-on-error: true` on the step if you would rather not stop the job for that.

Outputs: `status` (`up` or `down`), `region` (the location that decided it),
`response-time-ms` and `checked-at` (UTC).

## Silence alerts while you deploy

```yaml
- uses: 12happyhq/12happy-maintenance-window-action@v1
  with:
    api-key: ${{ secrets.HAPPY_API_KEY }}
    monitors: "3f6c0c1e-7a4b-4d51-9b0e-1c2d3e4f5a6b, 9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"   # or leave out for all
    duration: 20
- run: ./deploy.sh
```

### When the window ends

The window ends **when the job ends**, after every other step. Smoke tests that
run later in the same job stay inside it. To close it earlier, put the deploy in
a job of its own.

`duration` is the safety cap for a runner that dies before the window can be
ended. It is not the expected length. Keep it just above your longest deploy.

### When it cannot open the window

By default a problem never breaks your deploy: the step prints a warning and the
job carries on. That covers the Free plan (the warning says alerts are not
silenced and to upgrade), a wrong key or scope, a monitor that is not in the
organization, and a 12happy outage. A failure to *end* the window is always only
a warning, because `duration` closes it anyway.

Set `fail-on-error: true` if the deploy should stop when it cannot be silenced.
Bad inputs follow the same rule.

## Both in one job

Open the window, deploy, then check. The window ends when the job ends, so the check
runs inside it. That is what stops a bad deploy from paging while the check still fails
the workflow.

```yaml
steps:
  - uses: 12happyhq/12happy-maintenance-window-action@v1
    with:
      api-key: ${{ secrets.HAPPY_API_KEY }}
      duration: 20
  - run: ./deploy.sh
  - uses: 12happyhq/12happy-maintenance-window-action@v1
    with:
      mode: check
      api-key: ${{ secrets.HAPPY_API_KEY }}
      url: https://example.com/
```

## Inputs

| Input | Default | |
|---|---|---|
| `api-key` | required | A 12happy API key, see below. |
| `mode` | `maintenance` | `maintenance` or `check`. |
| `monitors` | `all` | Maintenance. `all`, or monitor IDs (UUIDs) separated by commas, spaces or new lines, at most 500. Copy an ID from the monitor's page in the console. |
| `duration` | `30` | Maintenance. Minutes, 1 to 10080. |
| `title` | `Deploy <repository>@<short sha>` | Maintenance. Shown on the window. |
| `suppress` | `alerts` | Maintenance. `alerts` keeps checking and silences alerts, so you still see how long the deploy took. `checks` stops probing as well. |
| `monitor` | | Check. The ID of the monitor. Give this or `url`. |
| `url` | | Check. The address of one of your monitors. Give this or `monitor`. |
| `timeout` | `60` | Check. Seconds to wait for the answer, 10 to 300. |
| `organization` | `me` | `me` is the key's own organization. A reseller passes a customer's organization UUID. |
| `api-url` | `https://be.12hpy.com/v1` | https only. |
| `fail-on-error` | `false` | Maintenance. See above. |

Outputs: `window-id` (maintenance; empty when no window was opened), and for a check
`status`, `region`, `response-time-ms` and `checked-at`.

## The API key

In the console create a key called "GitHub deploys" with **only** `monitors:write` and
keep it in a repository secret. Allowing a change on monitors allows reading them too,
which a check needs: it looks monitors up and reads the result. Maintenance alone only
needs `monitors:write`. The key acts with the role of the person who made it, so an
owner, admin or editor must create it (a viewer's key is refused).

On the [Free plan](https://www.12hpy.com/free-uptime-monitoring) the single API key is shared with the 12happy MCP server. A second
key for this action is a reason to move to Pro.

Never use the key in a workflow that runs code from forks (`pull_request` from forks,
`pull_request_target`), and give the job `permissions: {}`, since the action needs no
GitHub token.

## What it does with your key

- The key is masked in the log and sent only in the `Authorization` header, over
  https. It is never put in a URL, an output or an error message. Redirects are not followed.
- Response bodies are never printed: only the status, title and detail, and for a
  rejected request its validation messages. A check's failure message adds the
  monitor's name, the status code, the location, the error class and the first 200
  characters of the error.
- It does not contact your site. A check is made by 12happy and read through the API;
  with `url`, the host name is sent to 12happy to find the monitor.
- No dependencies: Node's built-ins only, no build step.
- Every request identifies itself as `12happy-action/1.1.0`, so 12happy can count how
  many organizations use the action. Nothing else is sent about you or your repository.

## Development

```
node --test
```

The tests run `main.js` and `post.js` as the runner does, against a stub server. The
workflow `e2e.yml` runs the action against a real test organization by hand: it needs
the secret `HAPPY_TEST_KEY` and the repository variables `HAPPY_E2E_UP_URL` and
`HAPPY_E2E_DOWN_MONITOR`.

### Releasing

The version is `VERSION` in `lib.js`, the number after `12happy-action/` above, and the
tag. To release 1.1.0: set all three, merge, then tag `v1.1.0` and move the `v1` tag to
the same commit (`git tag -f v1 v1.1.0`, then `git push -f origin v1`). A change that
keeps every existing workflow working stays on `v1`.
