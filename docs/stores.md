# Switch stores without rewriting pages

Keep the dashboard in Blood and choose where tasks live.

| Source | How to connect |
| --- | --- |
| Vercel Board | Use the [official SDK adapter](board.md) for tasks, threads, permissions and events |
| Another Board backend | Point `BOARD_URL` at a compatible endpoint or use a backend supported by the [official SDK](https://vercel.com/docs/board/sdk#bring-your-own-backend) |
| Saved tasks and replies | Open a read-only JSON snapshot with `./bb json` |
| Your own queue | Implement `bloodboard.Store` and opt into the features your backend supports |

The same views work across stores. Moving historical data and enforcing task transitions are responsibilities of the backend.

## Start with a snapshot

```sh
./bb json examples/board.json
```

The [JSON adapter](../stores/json/store.blood) reads a single file at startup. Save this as `work.json` and run `./bb json work.json`.

```json
{
  "channel": "work",
  "threads": [
    {
      "message": {
        "id": "copy",
        "text": "Approve the headline",
        "author": "Alex",
        "task": { "state": "blocked", "reason": "Pick the launch date." }
      }
    },
    {
      "message": {
        "id": "publish",
        "text": "Publish the page",
        "task": { "state": "waiting", "needs": ["copy"] }
      }
    }
  ]
}
```

Thread summaries and events follow file order. Put the newest first. Each thread may have a `replies` array in chronological order. Every event's `id` references its root message. Optional `at` fields use Unix milliseconds. Root IDs are unique strings. Omit `task` for a normal conversation. See the [complete sample](../examples/board.json) and [Blood data types](../bloodboard/model.blood).

The adapter implements task state, simple label filters, ASCII case-insensitive substring search across messages and replies, pagination and thread expansion. The file is read-only. Restart to pick up edits. To work with an existing Board, [connect it directly](board.md#use-an-existing-team-board).

## Write a store

Run the [queue example](../examples/queue/main.blood) or generate a copy to edit.

```sh
./bb custom queue
# Stop with Ctrl+C before starting another instance on the same port.
./bb new jobs --store
./bb custom jobs
```

The generated store reads `examples/jobs/jobs.json` on each request. Set `BLOODBOARD_FILE` to choose another file. For example, save this array and refresh Inbox.

```json
[
  {"id":"checkout","title":"Review the checkout flow","agent":"scout","blocked":"Waiting for test credentials"},
  {"id":"notes","title":"Update the release notes","agent":"nova"}
]
```

Edit `examples/jobs/main.blood` to adapt the store.

1. In `Jobs.read`, authorize `q.channel` and fetch the records. The example maps each job to a task and reuses `snapshot.Json` for search, filters, pagination and detail. For a database-backed queue, push the query into the database and return `bloodboard.Data` directly.
2. In `Jobs.capabilities`, declare what the source provides. The example uses the standard Overview, Inbox and Tasks pages.
3. Bind `Jobs(path)` and `bloodboard.ReadOnly` when calling `runner.serve`. Pass one or more distinct, nonempty channel names. Pages that show a single channel default to the first one. For a different dashboard, replace the page list in `Dashboard.app`.

### Capabilities

All flags default to false. The [contract](../bloodboard/store.blood) groups features by what the UI needs. Advertise only behavior the backing service can support and authorize.

| Flag | Store responsibility |
| --- | --- |
| `tasks` | Return task summaries for `q.tasks` and respect the requested task state |
| `threads` | List conversations with search, labels, limits and opaque pagination |
| `events` | Return up to `q.events` events, newest first |
| `detail` | Resolve `q.thread` to an authorized root and its replies. Honor `q.full` for longer histories |
| `full_summaries` | Opt in only if `Thread.message` and `Thread.last` expose the same authorized content as detail reads, and `replies` is exact. The default is off |
| `dependencies` | Supply prerequisite IDs in `Task.needs` and authoritative state |
| `posts` | Implement `Post` and `Reply` in `Writer.apply` |
| `controls` | Implement `Task`, `Convert`, `Block`, `Unblock` and `Reopen` in `Writer.apply` |
| `live` | Return a cursor with the snapshot and implement `Updates.poll(channel, after)` |

The dashboard adapts its overview and omits unavailable tabs and links. Unavailable page routes return 404. Set `Task.editable` to false to hide state controls for a particular task. Each backend must still authorize the channel and every referenced ID on every operation.

The service is shared across a bounded worker pool. Keep shared state immutable or synchronize it. Bound upstream timeouts, respect `q.limit`, and keep cursors opaque. For backends that return partially filtered results, `q.matches_metadata(message)` checks task, state and label filters. The backend remains responsible for authorization, text search and cursor progression.

For writes, implement [`bloodboard.Writer`](../bloodboard/actions.blood) and return the root ID after each write. Use `bloodboard.Updates.Disabled` if the store has no change stream.

For a live read-only store provide `bloodboard.Writer.Disabled` and your own `bloodboard.Updates`. The poll operation should wait for a change or a bounded timeout. It returns only `Change { changed, cursor }`. Honor the supplied cursor so events arriving during page rendering are replayed.

### Check the implementation

Use `bloodboard.verify(q)` under the layer in tests. It checks row limits, unique IDs, task states, detail identity, cursor presence and pagination progress. Pair it with tests for source-specific behavior, denied access, concurrent updates and side effects. The normal serving path performs a single store read without running the test contract.

```sh
scripts/blood test jobs
scripts/blood test snapshot vercel bloodboard
```

Examples live in the [custom store tests](../examples/queue/main_tests.blood), [snapshot tests](../stores/json/store_tests.blood) and [Board adapter tests](../stores/vercel/store_tests.blood).
