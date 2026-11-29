# 12happy Maintenance Window

Silence [12happy](https://12hpy.com) alerts while you deploy. The action opens a
maintenance window when the job starts and ends it when the job ends, also when
the job fails or is cancelled. No alert goes out and no incident opens for the
monitors in the window while you restart things.

Maintenance windows are on the **Pro and Agency** plans.

```yaml
- uses: 12happyhq/12happy-maintenance-window-action@v1
  with:
    api-key: ${{ secrets.HAPPY_API_KEY }}
    monitors: "3f6c0c1e-7a4b-4d51-9b0e-1c2d3e4f5a6b, 9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d"   # or leave out for all
    duration: 20
- run: ./deploy.sh
```

Never pass the key to a workflow that runs fork code (`pull_request` from forks, `pull_request_target`).

## When the window ends

The window ends **when the job ends**, after every other step. Smoke tests that
run later in the same job stay inside it. To close it earlier, put the deploy in
a job of its own.

`duration` is the safety cap for a runner that dies before the window can be
ended. It is not the expected length. Keep it just above your longest deploy.

## Inputs

| Input | Default | |
|---|---|---|
| `api-key` | required | A 12happy API key with the `monitors:write` scope. |
| `monitors` | `all` | `all`, or monitor IDs (UUIDs) separated by commas, spaces or new lines, at most 500. Copy an ID from the monitor's page in the console. |
| `duration` | `30` | Minutes, 1 to 10080. |
| `title` | `Deploy <repository>@<short sha>` | Shown on the window. |
| `suppress` | `alerts` | `alerts` keeps checking and silences alerts, so you still see how long the deploy took. `checks` stops probing as well. |
| `organization` | `me` | `me` is the key's own organization. A reseller passes a customer's organization UUID. |
| `api-url` | `https://be.12hpy.com/v1` | https only. |
| `fail-on-error` | `false` | See below. |

Output: `window-id`, empty when no window was opened.

## The API key

In the console create a key called "GitHub deploys" with **only** `monitors:write`
and keep it in a repository secret. The action never reads anything. The key acts
with the role of the person who made it, so an owner, admin or editor must create
it (a viewer's key is refused).

## When it cannot open the window

By default a problem never breaks your deploy: the step prints a warning and the
job carries on. That covers the Free plan (the warning says alerts are not
silenced and to upgrade), a wrong key or scope, a monitor that is not in the
organization, and a 12happy outage. A failure to *end* the window is always only
a warning, because `duration` closes it anyway.

Set `fail-on-error: true` if the deploy should stop when it cannot be silenced.
Bad inputs follow the same rule.

## What it does with your key

- The key is masked in the log and sent only in the `Authorization` header, over
  https. Redirects are not followed.
- Response bodies are never printed: only the status, title and detail, and for a
  rejected request its validation messages.
- No dependencies: Node's built-ins only, no build step.

## Development

```
node --test
```

The tests run `main.js` and `post.js` as the runner does, against a stub server.
