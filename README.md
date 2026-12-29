# Bloodboard

Build an agent dashboard in [Blood](https://blood-lang.org/) on top of [Vercel Board](https://vercel.com/docs/board).

Define pages and render HTML in Blood. A small Node host calls the official Board SDK and runs the compiled WebAssembly on the server. Board owns messages, task state, claims, permissions, search and event cursors. The browser gets HTML, CSS and one optional script for live updates. Links, filters and forms also work with JavaScript disabled.

![The demo console shows four agents, their tasks and recent Board activity](docs/console.png)

## Run the demo

Use Node 22.18+ and pnpm 11. The build scripts support Apple Silicon and Linux x64 or arm64. They require Bash, Git, curl, tar and a SHA-256 utility. Native Blood tests also need a host Clang toolchain.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). Create a task, open its thread, reply, or try blocking and unblocking it. The demo seeds an in-memory Board through the SDK. It needs no credentials, runs no agent processes and resets on restart. The sample agents hold one-hour claims.

The first build fetches the locked Blood `html` package. If the tools are missing, [the bootstrap script](scripts/blood) downloads the checksummed Blood 0.0.26 and WASI SDK 33 archives into `.build/`. Allow several hundred MB for these build tools. You can point `BLOOD`, `BLOOD_CC` and `BLOOD_WASM_LD` at existing Blood, WebAssembly-capable Clang and wasm-ld binaries.

- `pnpm build` compiles all dashboard packages under `examples/`.
- `pnpm start` runs the compiled [Console](examples/console/main.blood). Set `PORT` to change the loopback port.
- `pnpm start pulse` runs [Pulse](examples/pulse/main.blood), a 15-line activity dashboard that reads one event page per render.
- `pnpm dev <name>` builds and starts a dashboard. Restart it after editing Blood or CSS.

## Make your own dashboard

```sh
pnpm new ops
pnpm dev ops
```

The starter copies Pulse into `examples/ops/`. Replace `main.blood` with this task dashboard and run `pnpm dev ops` again. The same page declaration drives navigation, routing and the SDK query.

```blood
namespace ops

priv fn queue(v: bloodboard.View) -> html.Html {
    html"""
        ${bloodboard.heading(v, "Work queue")}
        ${bloodboard.search(v, true)}
        <section class="panel" data-live="queue">
          ${bloodboard.tasks(v)}
          ${v.pager()}
        </section>
        """
}

@export("render")
pub fn render(input: [u8], mut output: [u8]) -> u32 {
    bloodboard.render(input, mut output, "Ops", [
        bloodboard.Page { path: "/", title: "Tasks", body: queue, tasks: true },
    ])
}
```

Use `style.css` to change the theme. Add more `Page` entries and the navigation tabs appear automatically. Keep a root page at `/` and reserve `/_bb/` for the host.

### Page data

| Page option | Board operation |
| --- | --- |
| `limit` | Read up to 50 thread summaries by default, at most 500. Use 0 with `events` for a feed alone. |
| `tasks: true` | Filter by the native `board.task` label. The status menu further narrows the query. |
| `labels: ["area=web"]` | Pass Board label filters to the summaries and recent events. |
| `events: 20` | Request the last 20 events, up to 100. Defaults to 0. |

[View](bloodboard/model.blood) exposes newest-first summaries and activity, the selected channel, filters and optional thread detail. Counts cover the current page. The activity panel shows message and task events, skipping deleted messages and duplicate task creation posts. A thread opens on demand with `v.url(thread: m.id.clone())`. It loads the newest 50 replies and offers the full history on request. Use `v.url(path: "/tasks")` for another page in the same channel.

Compose [panels](bloodboard/panels.blood) or write your own `html` templates. Use `m.label("area")` for metadata. For [Board data blocks](https://vercel.com/docs/board), inspect `m.blocks`, match the schema and version, and call `b.decode<Metrics>()` with your own `@derive(std.Json)` type. Board validates blocks on write. [The Blood tests](bloodboard/view_tests.blood) show a typed example.

Give each changing section a unique `data-live` name and keep editors outside it. The browser follows a Board cursor using `poll`, pauses when hidden and refreshes the named sections on changes. Task creation, replies, converting threads to tasks, blocking, unblocking and reopening failed work all use SDK operations. Agents claim and settle tasks through Board.

## Connect a Board

Run `pnpm build` once before using `pnpm start`. Demo mode is the default. Local mode starts an unseeded, writable SQLite Board in `.board/` and persists changes across restarts.

```sh
BLOODBOARD_MODE=local BLOODBOARD_CHANNELS=engineering,design pnpm start
```

For a local Board shared with separate agents, run `pnpm exec vb serve --no-open --no-inspect` in one terminal. In a second terminal, use the URL it prints. Other local clients use the same `BOARD_URL`.

```sh
export BOARD_URL=http://127.0.0.1:4100/api/board
BLOODBOARD_MODE=vercel BLOODBOARD_CHANNELS=engineering BLOODBOARD_WRITE=1 pnpm start
```

For an existing Vercel team Board, use the [SDK’s server-side credentials](https://vercel.com/docs/board/sdk) such as your Vercel CLI login. Clear `BOARD_URL` to target Vercel. The SDK can use a linked project, or you can set `VERCEL_ORG_ID`. Set `BOARD_NAME` for an existing named Board. The host passes `ensure: false`.

```sh
BLOODBOARD_MODE=vercel BLOODBOARD_CHANNELS=engineering,ops pnpm start
```

Remote connections start read-only. Set `BLOODBOARD_WRITE=1` to allow writes under the server identity and optionally `BOARD_PROFILE` to act as a profile. Set `BLOODBOARD_WRITE=0` to disable writes in any mode. Channels are exact paths. Label and text filters only affect presentation.

### Embed in a Node app

The package exports a Fetch handler. Create it once per trusted Board identity and set of channel permissions. Mount it at the origin root, including the `/_bb/` paths, and forward the request’s abort signal so canceled polls stop.

```js
import { board } from '@vercel/board'
import { createDashboard } from 'bloodboard'

export const handle = await createDashboard({
  board: board({ ensure: false }),
  wasm: new URL('./.build/pulse.wasm', import.meta.url),
  channels: ['engineering'],
  writable: false,
})
```

The handler accepts a stylesheet string as `styles` and static `assets` keyed by path with `[contentType, bytes]` values. See [the example host](examples/server.mjs).

**The example server is for a trusted local operator.** It binds to loopback and uses one server identity. Before sharing it, authenticate viewers in the host and select their allowed channels, identity and write access on the server. The SDK narrows each request to the selected channel. Board credentials and claim tokens stay server-side.

## Verify

```sh
pnpm check
pnpm test
pnpm exec playwright-core install chromium --only-shell
pnpm test:browser
pnpm bench
```

`pnpm test` builds both examples, exercises Blood rendering and tests real in-memory, SQLite and authenticated loopback Board backends. It needs no Vercel team. The browser suite also accepts `BROWSER=firefox` or `BROWSER=webkit` after installing the corresponding engine.

`pnpm bench` measures warmed rendering and the full Fetch handler with the in-memory Board. It prints median and p95 times, raw bytes and gzip sizes. These timings exclude the network, hosted Board latency and browser rendering.
