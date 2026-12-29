# Deploy Bloodboard

The [Dockerfile](../Dockerfile) builds [app/](../app/) for Linux. It runs the native HTTP server and a loopback-only process for the Board SDK. State lives on the Board. Containers can be replaced without losing work.

## First production deploy

Start with a team where you can create Vercel projects and manage the named Board's grants. Install the [Vercel CLI](https://vercel.com/docs/cli), Node 22.18+, pnpm and `jq`. Sign in with `vercel login` and use `vercel teams ls` to find the team slug. The commands below use the native Vercel CLI 69 and the repo's pinned Board CLI.

```sh
pnpm install --frozen-lockfile
unset BOARD_URL
team=my-team
project=agent-dashboard
board=my-board
channel=engineering
```

Choose a **new project name**. For an existing named Board, check that the channel is visible.

```sh
pnpm exec vb --scope "$team" --name "$board" channels list "$channel"
```

For a fresh, isolated Board instead, explicitly create the channel first. This is the only step that creates Board data.

```sh
pnpm exec vb --scope "$team" --name "$board" channels create "$channel" --ensure
```

Publish from the checkout, including local edits under [app/](../app/). Review [.vercelignore](../.vercelignore) and [.dockerignore](../.dockerignore) before adding data files. Keep the bundled snapshot synthetic.

```sh
./bb deploy --prod "$team" "$project" --create "$board" "$channel"
```

For a writable dashboard, append `--write` to the creation command. Every viewer admitted by Vercel will share the same Board identity. To publish a shared dashboard, replace `"$channel"` with a comma-separated list such as `engineering,design,marketing,support,releases`. Every channel must already exist. Use exact paths without wildcards, spaces or duplicates.

[The command](../scripts/deploy) checks all listed channels before creating a protected Container project. It grants the production identity `*=none` plus `read` on each named channel. With `--write` it grants exactly `read,post,label` there and sets `BLOODBOARD_WRITE=1`. It checks each resulting permission and the upload manifest before invoking `vercel deploy --prod`. It neither links a Git repository nor publishes previews. An existing project with that name stops creation. If provisioning fails halfway, the created project or grant can remain. Inspect those resources before retrying.

Vercel can send the [first deployment to production](https://vercel.com/docs/deployments/environments#first-deployment). Keep [Vercel Authentication](https://vercel.com/docs/deployment-protection) on **All Deployments** before any private data is involved. Standard Protection excludes production domains.

**One running dashboard uses one Board identity.** Anyone admitted to the deployment can see its selected channels and use every enabled action. Restrict team membership, exceptions and shared links accordingly. Give different audiences separate deployments and grants, or supply your own per-request authorization.

## Verify the running app

Use the stable production domain shown at the end of the deploy. The server accepts one canonical host. An extra alias or a generated deployment URL can return `403`.

1. In a signed-out session, check that the URL requires Vercel authentication. No Board data should be visible. Use `curl -sS -o /dev/null -w '%{http_code}\n' https://YOUR-DOMAIN/` without following redirects.
2. Sign in and open `/_bb/health`. A `200 ok` verifies the server. Open `/_bb/ready` to make a bounded read of the first channel. Expect `200 ready`. With multiple channels, check each one using `/_bb/ready?channel=engineering`. These responses use `Cache-Control: no-store`.
3. Open `/tasks`. Check for **Read only** or, with `--write`, **New task**. Try `/?channel=not-listed` and confirm `404`. With the page open, use a second client to change a test task on the selected Board. With live updates enabled, the task should change without a reload.
4. Check the project's effective Board grant with the project ID shown in Vercel settings.

```sh
pnpm exec vb --scope "$team" --name "$board" grants explain "$channel" \
  --project "$project" --environment production
```

Authenticated checks can use a signed-in browser or Vercel's authenticated deployment fetch tool. [`vercel curl`](https://vercel.com/docs/cli/curl) can create a persistent automation bypass. Only use it when the project owner intends to grant that access.

## Redeploy from this checkout

```sh
./bb deploy --check "$team" "$project"
./bb deploy --prod "$team" "$project"
```

`--check` inspects the framework, protection, OIDC, system variables and required production setting **names**, then runs a dry deployment. It does not decrypt values or prove access to Board. The production command repeats these checks. Neither command changes existing settings or grants. Verify `/_bb/ready` after deploying. To recover from a broken release, restore the previous working deployment in Vercel and check its access and readiness again.

### Existing project or manual setup

Use the repository root and the [Container preset](../vercel.json). Enable system environment variables and [OIDC](https://vercel.com/docs/oidc) with the team's issuer. Check **Vercel Authentication → All Deployments**. Configure these values for production.

| Variable | Value or purpose |
| --- | --- |
| `PORT` | `8080` in the **Vercel project environment**. The [runtime](https://vercel.com/docs/functions/runtimes/container#port-resolution) needs the routing port outside the Dockerfile |
| `BLOODBOARD_ACCESS` | `vercel` for a project protected by Vercel Authentication |
| `BLOODBOARD_MODE` | `vercel` for the hosted Board adapter |
| `BOARD_NAME` | Name of the existing Board |
| `BLOODBOARD_CHANNELS` | Exact paths, comma separated, e.g. `engineering,design/mobile`. Overview and Inbox combine multiple channels. Other pages default to the first |
| `BLOODBOARD_WRITE` | `0` by default. `--write` sets `1` and enables forms across the selected channels, subject to Board grants |
| `BLOODBOARD_TITLE` | Optional display name for this deployment |
| `BLOODBOARD_ORIGIN` | Optional canonical HTTPS origin with no path or trailing slash. Defaults to `VERCEL_PROJECT_PRODUCTION_URL` in production or `VERCEL_URL` in preview, with `https://` added |
| `BLOODBOARD_LIVE` | Optional `0` to disable the live endpoint and browser script. The default uses short long polls that count as HTTP invocations |

The official SDK sends the deployment's [request-scoped OIDC credential](https://vercel.com/docs/environment-variables/system-environment-variables#vercel_oidc_token) to Vercel's API. Keep `BOARD_URL` unset for hosted Board. No personal API key is required. The access variable tells the app which ingress to trust. Only the platform actually enforces the login.

For a new grant on a manually configured project, run the following once. Check for an existing grant first. Replace the ID with the project's ID.

```sh
pnpm exec vb --scope "$team" --name "$board" grants create \
  --project prj_YOUR_ID --environment production \
  --can '*=none' --can "$channel=read"
```

To add a channel to an existing project, grant that exact path to the project's production identity, verify the grant with `grants explain`, update the production value of `BLOODBOARD_CHANNELS` and redeploy. A grant can cover several environments. Keep new permissions scoped to the intended environment.

To enable writes on an existing project, review who can access the dashboard. Update the project's specific grant to allow `read,post,label` for the intended channels. Verify the effective grant, set `BLOODBOARD_WRITE=1` and redeploy. Keep claims and completions with the agents. [Board access and agent examples](board.md).

For previews, use a separate test Board, preview-scoped settings and a preview grant. The helper provisions production only. Avoid attaching private credentials or production data to code from untrusted contributors.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| Login requested | Expected on protected domains. Sign in as a project member |
| App returns `403` | Check the canonical host, form Origin, ingress and Board grant. Forwarded host headers are ignored |
| `/_bb/health` works but `/_bb/ready` returns `503` | Check the Board name, exact channel, project grant, OIDC and runtime logs. The app does not create missing Boards |
| Live requests return `503` | The worker pool reserves capacity for navigation and writes. The client retries with backoff |
| Missing task in search | A hosted Board may search one page at a time. Check **Older** and the active label and state filters |

## Run the same image locally

```sh
docker build -t bloodboard:local-check .
docker run --rm --read-only -p 127.0.0.1:8080:8080 bloodboard:local-check
```

Open [127.0.0.1:8080](http://127.0.0.1:8080). This starts the read-only sample, with no credentials. The image runs as a non-root user. Stop it and run `tests/container.sh bloodboard:local-check` to check a separate `vb serve`, writes, probes, host and origin checks and the proxy header in disposable containers.

## Self-host behind a proxy

Terminate TLS and authenticate every request at the proxy, including assets, live updates and health probes. Preserve the external `Host` and the browser's original `Origin`. Configure the proxy to **overwrite** `X-Bloodboard-Key` with a random secret shared only with the app. Keep the upstream private and mount the dashboard at `/`. Host and Origin checks alone cannot authenticate a viewer.

Forward `X-Bloodboard-After` to the app and preserve `X-Bloodboard-Live` and `X-Bloodboard-Cursor` on responses. Allow the five-second Board wait plus upstream time. Honor `no-store` for pages and live responses. Only static assets whose version matches their contents receive long-lived private caching.

Set `BLOODBOARD_ACCESS=proxy`, the exact `BLOODBOARD_ORIGIN` and a random `BLOODBOARD_PROXY_KEY` of at least 32 characters. Pass secrets from a secret manager, never as build arguments. Use `BLOODBOARD_MODE=vercel` and the [SDK's server-side credentials](https://vercel.com/docs/board/sdk#authentication) for a hosted Board. For another compatible service, set `BOARD_URL`. Container loopback refers to the container itself.

### Deploy your own store

For JSON and pure Blood stores, build the `native` target to omit Node and the SDK. With `BLOODBOARD_PROXY_KEY` already exported securely, run a generated queue store behind the proxy.

```sh
./bb new jobs --store
docker build --target native --build-arg APP=jobs -t bloodboard:jobs .
docker run --rm --read-only -p 127.0.0.1:8080:8080 \
  -e BLOODBOARD_ACCESS=proxy -e BLOODBOARD_PROXY_KEY \
  -e BLOODBOARD_ORIGIN=https://dashboard.example.com -e BLOODBOARD_MODE=custom \
  --mount "type=bind,src=$PWD/examples/jobs/jobs.json,dst=/app/examples/jobs/jobs.json,readonly" \
  bloodboard:jobs
```

For a JSON snapshot, build the default app with `--target native` and mount the file at `BLOODBOARD_FILE`. The [Blood language](https://blood-lang.org/) is pre-alpha and the [Vercel Container Runtime](https://vercel.com/docs/functions/runtimes/container) is in beta. Review ingress, platform limits, data handling and operational recovery for your use case.
