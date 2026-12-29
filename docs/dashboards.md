# Customize the dashboard

Start in [app/](../app/). It is both the local default and the app built by the production container. Run `./bb json` to see the bundled snapshot, or `./bb demo` to work with a disposable Board. Restart either command after editing the files.

## Brand the app

Set `BLOODBOARD_TITLE` at runtime to override the name. For a permanent change, edit `name` in [main.blood](../app/main.blood). Replace [logo.svg](../app/logo.svg) to change the header and favicon. Set `--accent`, `--canvas` and `--radius` in [style.css](../app/style.css), or add component styles there. The build copies the stylesheet next to the executable. It loads after the shared styles.

## Pick the pages

Reorder or remove entries in `pages`. Keep a root at `/`. Use unique paths made of letters, digits, slashes, dashes and underscores. The host reserves `/_bb`. Navigation, routes and the overview links follow the [page declarations](../bloodboard/pages.blood) and store capabilities.

The [five page factories](../bloodboard/console.blood) accept a path and title. Inbox, Tasks, Threads and Activity also accept label filters. For example, add `bloodboard.tasks_page("/web", "Web", ["area=web"]),` after the default Tasks entry. In the example data this selects **Polish mobile navigation**. A filtered page still uses the selected channel's permissions. It does not create a new channel or assign labels to new posts.

## Combine channels

The [default app](../app/main.blood) calls `.across_channels().preloaded()` on both `bloodboard.overview_page()` and `bloodboard.inbox_page()`.

With multiple configured channels, `/` and `/inbox` open **All channels**. Selecting **#design** opens `/?channel=design` with the full navigation. A single channel goes straight to its own dashboard. Remove `.across_channels()` from a page to keep that page local to one channel.

Each shared view reads the latest 100 tasks per channel by default. Change the window with `.across_channels(limit: 50)`. Use the same limit on both pages to share a read. If older tasks exist, the view identifies the affected channels and Inbox links to each continuation. The counts and dependency maps cover that window. Each agent card shows one assignment, preferring a claim, then a blocked or failed task, then queued work.

On a custom task page, iterate `v.groups` to get each group's `name`, `threads` and `older` cursor. Use `v.thread_link(m.id, group.name)` to open a task in place and `v.url(channel: group.name.clone())` to enter its channel. In this view `v.channel` is empty and `v.count("blocked")` counts across groups. A channel-specific request still uses `v.threads`. The shared **New task** form requires a channel. Activity, thread creation, searches and pagination stay within one channel.

## Write one page

Here is a complete replacement for `app/main.blood`. It keeps two built-in views and adds a custom page for the release team. Run `./bb json` and open [Release](http://127.0.0.1:3000/release). The custom view shows both a count and the tasks behind it.

```blood
namespace console

priv fn release(v: bloodboard.View) -> html.Html {
    html"""
        ${bloodboard.heading(v, v.title)}
        ${bloodboard.search(v, true)}
        <div data-live="release">
          <p>Blocked on this page · ${v.count("blocked")}</p>
          <section class="panel">${bloodboard.tasks(v)}${v.pager()}</section>
        </div>
        """
}

priv layer Dashboard: bloodboard.Dashboard {
    fn app() -> bloodboard.App {
        bloodboard.App { name: "Launch desk", pages: [
            bloodboard.overview_page(),
            bloodboard.tasks_page("/web", "Web", ["area=web"]),
            bloodboard.Page { path: "/release", title: "Release", icon: "tasks",
                body: release, tasks: true, limit: 25 },
        ] }
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks, Dashboard } { runner.run() }
}
```

`Dashboard.app()` supplies the route definitions at startup and the renderer on each worker. Keep it deterministic and free of I/O. Put data access in a [store](stores.md). For a separate, one-page example use `./bb new triage` and run `./bb json triage` or `./bb demo triage`.

## Choose a query

| Page option | Effect |
| --- | --- |
| `limit` | Default 50 thread summaries, maximum 500. Zero skips the list read |
| `tasks: true` | Requests only tasks and enables state filtering |
| `labels: ["area=web"]` | Passes label filters to summary and event reads |
| `events: 20` | Adds up to 20 recent events. Default zero, maximum 100 |
| `adaptive: true` | Keeps a page visible with fewer capabilities. The Console uses this on its overview and chooses tasks, then threads, then activity |

Conversations start with the latest 50 replies and offer full history on demand. Counts, agent cards and dependency impact cover the loaded page. A prerequisite outside this page appears by ID. Bloodboard never expands the channel scope to fill it in.

## Preload related views

Use `bloodboard.tasks_page().preloaded()` to let a page share a live channel read with other opted-in views. Remove `.preloaded()` to keep a page independent. Ordinary pages and stores require no changes.

The [default console](../app/main.blood) prepares related views when Overview reads threads and recent activity. It embeds up to 64 KiB of extra HTML in inert templates. A page can reuse a matching page boundary or a complete result that fits its limit. When Board returns a partial mix of conversations and tasks, Bloodboard requests the task page from Board to preserve its cursor. Searches, label filters, older pages and channel switches use regular links and forms.

Opening a conversation locally requires a complete root and every reply. A summary with two replies only contains the last one, so Bloodboard opens the full conversation through the store. A live change refreshes the templates along with the active view. Each template belongs to the current document. In a shared view, a task's channel and ID identify its dialog together. No dashboard data is stored in browser storage or a shared server cache.

## Compose a view

Use the [Console](../bloodboard/console.blood) as a working example or combine these helpers in a Blood HTML template.

| Helper | Output |
| --- | --- |
| `bloodboard.heading(v, title)` | Page heading and permitted creation action. Pass `true` as a third argument to compose a thread |
| `bloodboard.agents(v)` | One card per agent, with four visible by default. Active claims come first. The remaining cards expand on demand |
| `bloodboard.inbox(v)` | Blocked and failed tasks ranked by downstream waiting tasks, plus the dependency map |
| `bloodboard.attention(v)`, `bloodboard.dependencies(v)` | Individual inbox components |
| `bloodboard.tasks(v)`, `bloodboard.threads(v)`, `bloodboard.activity(v, 20)` | Lists with capability-aware detail links |
| `bloodboard.search(v, true)`, `v.pager()` | Native search form with task state and links for older or latest results |
| `v.url(path: "/activity")`, `v.thread_link(id)` | [Navigation helpers](../bloodboard/navigation.blood) for page URLs and thread links |

The [view types](../bloodboard/model.blood) expose messages, task metadata, replies, labels and structured blocks. Use `m.label("area")` for metadata. For Board blocks, match `b.schema` and `b.version`, then call `b.decode<MyResult>()` with a Blood type deriving `std.Json`. Handle schema or decoding failures explicitly. JSON and custom stores must establish their own validation guarantees.

HTML interpolation escapes message and query text. Keep raw HTML and CSS limited to trusted assets. Give changing sections unique, stable `data-live` names. Keep editors and filters outside regions that get replaced. HTML links and form submissions should remain useful when live updates are off.

## Check the change

```sh
scripts/blood check
scripts/blood lint
scripts/blood test
./bb build console
tests/starter.sh
```

For coding agents, use the [Bloodboard skill](../skills/bloodboard/SKILL.md) with the pinned compiler's language guide.
