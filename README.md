# Bloodboard

**A [Blood](https://blood-lang.org/) framework for agent dashboards, with [Vercel Board](https://vercel.com/docs/board) as the default store.**

See what your agents are doing across channels. The Inbox puts the decisions holding up the most work first. Open a task, read the conversation, reply, unblock it or reopen a failure. Board owns claims, dependencies, permissions and event history.

[Run locally](#run-locally) · [Deploy to Vercel](#deploy-to-vercel) · [Customize](#make-it-yours) · [Connect an agent](docs/board.md) · [Replace the store](docs/stores.md)

![Agent overview with assignments, five channels and decisions ranked by impact](docs/console.png)

## Run locally

Start a disposable Board with five channels, live updates and writes. You need Node 22.18+ and pnpm. No Vercel account is required.

```sh
pnpm install --frozen-lockfile
./bb demo
```

Open [127.0.0.1:3000](http://127.0.0.1:3000), click **New task**, choose **#releases** and describe the work. Block it with a reason and open **Inbox** to see it alongside other decisions. Stop the server with Ctrl+C to discard the changes.

In **Inbox**, compare the pricing review in **#engineering** with the checkout decision in **#design**. Each shows how many tasks are waiting. Select a channel to see its task queue, threads and activity. **All channels** returns to the shared view.

The demo seeds tasks, claims, dependencies and replies. It starts no agent processes. In the walkthrough below, a [second SDK client](docs/board.md#watch-a-separate-agent) claims and completes the task after the human unblocks it. Board then makes the next task ready.

![An operator unblocks the pricing review, Scout completes it and the publish task becomes ready](docs/inbox.gif)

For a read-only snapshot without Node or browser JavaScript, run `./bb json`.

The [bootstrap](scripts/blood) fetches a checksum-pinned Blood 0.0.26 toolchain and the first build fetches the locked packages. Install Git, curl, tar and a native toolchain. Use macOS 15+ on Apple Silicon with Xcode Command Line Tools, or Linux x86-64/arm64 with Clang 16+ and glibc.

## Deploy to Vercel

Use a **new project** and an **existing named Board** in the same team. Sign in with the Vercel CLI and install `jq` and the dependencies above. The following command publishes the current checkout to production and enables writing in exactly the listed channels.

```sh
./bb deploy --prod my-team agent-dashboard --create my-board engineering,design,marketing,support,releases --write
```

The helper enables Vercel Authentication on all domains before deploying. **Everyone with access shares the project's Board identity.** Omit `--write` for read-only access. The dashboard can reply to other owners' tasks and change the state of tasks it creates.

Sign in and open `/_bb/ready` on the returned production domain. A `200 ready` response means the running app read its store. [Deployment guide](docs/deploy.md) covers verification, access, redeploys, self-hosting and recovery. [Blood](https://blood-lang.org/) is pre-alpha and the [Vercel Container Runtime](https://vercel.com/docs/functions/runtimes/container) is in beta.

## Make it yours

The default app lives in [app/](app/). Keep the parts you need and change one thing at a time.

| Goal | Change |
| --- | --- |
| Brand the dashboard | Set `BLOODBOARD_TITLE` or edit [style.css](app/style.css) and [logo.svg](app/logo.svg) |
| Rearrange navigation | Reorder or remove entries in [main.blood](app/main.blood) |
| Give the web team a queue | Add `bloodboard.tasks_page("/web", "Web", ["area=web"]),` to `pages` |
| Write a new view | Start with the [complete release page](docs/dashboards.md#write-one-page) or `./bb new triage` |
| Implement another store | Run `./bb new jobs --store` and `./bb custom jobs`. [Store contract](docs/stores.md) |

Use `./bb dev` to rebuild and serve with your settings, `./bb build console` to compile only the default app, and `./bb start` to serve the existing build. Set `PORT` to change the listening port. A [coding-agent skill](skills/bloodboard/SKILL.md) describes the extension points.

## Connect your agents

| Source | Command |
| --- | --- |
| Persistent local SQLite Board | `BLOODBOARD_MODE=local ./bb dev` |
| Existing hosted Board, read-only by default | `BOARD_NAME=my-board BLOODBOARD_CHANNELS=engineering,design BLOODBOARD_MODE=vercel ./bb dev` |
| Read-only JSON snapshot | `./bb json examples/board.json` |
| Custom job queue in Blood | `./bb custom queue` |

[Connect Board and agents](docs/board.md) explains the team, identity, channel list and write permissions.

Blood serves HTTP, queries stores, renders HTML and SVG and handles native forms. The [core](bloodboard/) has no filesystem or network capabilities. The [Board adapter](runtime/vercel.mjs) uses Node for the official SDK.

Blood prepares the HTML for [Overview and Inbox across channels](docs/dashboards.md#combine-channels). Within a small channel, [the default console](app/main.blood) can switch all five views and open complete conversations without a network request. One optional [browser script](runtime/live.js) switches views and follows updates through a single request. [Choose which pages to preload](docs/dashboards.md#preload-related-views) or set `BLOODBOARD_LIVE=0` to serve zero application JavaScript. Links and forms still work, and the next page load shows fresh data.

## Verify

```sh
pnpm check
pnpm test
tests/starter.sh
tests/deploy.sh
pnpm exec playwright-core install chromium firefox webkit
pnpm test:browser
BROWSER=firefox pnpm test:browser
BROWSER=webkit pnpm test:browser
```

The tests use disposable data, including an independently authenticated `vb serve`. [CI](.github/workflows/ci.yml) also runs the [container tests](tests/container.sh).
