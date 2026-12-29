---
name: bloodboard
description: Build or modify agent dashboards and stores in a Bloodboard checkout using Blood and Vercel Board. Use for Bloodboard pages, data adapters and live task views.
---

# Bloodboard

Work in the checkout containing `bb` and `workspace.blood`. Inspect the requested example first. Run `scripts/blood` for the pinned compiler. Its language guide lives in `.build/blood-<version>/share/skill/` after bootstrap, using the toolchain version from `workspace.blood`.

## Choose a starting point

- Start in `app/main.blood` for the default deployment. Edit `app/style.css` and `app/logo.svg` for branding. Pick or reorder the page factories in `bloodboard/console.blood`. See `docs/dashboards.md` for a tested custom page.
- For a small bespoke app use `./bb new NAME`, then edit `examples/NAME/main.blood` and `style.css`. The starter is a feed. Keep one root at `/` and leave `/_bb` for the server.

## Keep the app in Blood

- Read `bloodboard/pages.blood` for page selection, `bloodboard/model.blood` for the view and `bloodboard/console.blood` for built-in pages. Use `tasks: true`, `labels`, `limit` and `events` to shape the store query. For a feed alone, set `limit: 0`. Counts and dependency impact cover the loaded page.
- Use Blood HTML interpolation for text. For live views, give each changing region a distinct, stable `data-live` name and leave drafts outside that region. Use `v.thread_link(id)` for capability-aware links. Keep navigation and actions usable through HTML links and forms.
- Let Board enforce channel access, task transitions, leases and event cursors. Use the existing SDK bridge. Never pass credentials or claim tokens to a page. Scope reads and writes to the selected channel.
- For a custom store, start with `./bb new jobs --store`. Map records to the existing model as in `examples/queue/main.blood`. See `docs/stores.md` before adding optional writes or live updates.

## Verify the requested path

Use `scripts/blood check`, `scripts/blood test` and `./bb build NAME`. Exercise the target app via `./bb json NAME`, `./bb custom NAME` or the disposable `./bb demo NAME`. Use `PORT=0` for an available port. Test custom stores with `bloodboard.verify(q)`. For changes to shared Board flows, run `pnpm test` and `pnpm test:browser` with the SDK and browser installed. Run `tests/starter.sh` when changing the template or guide.

Read `docs/deploy.md` for hosting. `./bb deploy --check TEAM PROJECT` inspects an existing project. Publish only to an authorized target. Verify anonymous denial, authenticated `/_bb/ready` and the expected Board data separately. Never expose a claim or OIDC credential.
