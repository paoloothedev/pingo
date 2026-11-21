# Contributing to Pingo

Thanks for helping. Pingo is used by agencies that run many client businesses on one install, and it sends real WhatsApp
messages, so a few rules matter more than usual.

## Set up

```bash
npm run setup        # installs root, server and client dependencies
npm run dev          # server on :3001 (node --watch) + client on :5173 (Vite, proxies /api)
npm test --prefix server
npm run build --prefix client
```

Node 18–22. A new install opens the setup wizard; for local experiments `SEED_ADMIN=1 ALLOW_DEFAULT_PASSWORD=1` gives you an
`admin` / `admin` account. Point `DB_PATH`, `GMAPS_JOBS_FILE` and `WA_AUTH_DIR` at a temp folder to keep test data apart.

## Rules

1. **Workspace isolation.** Every query on a workspace table filters by `req.project.id`, every insert sets `project_id`, and
   lookups by id are `WHERE id = ? AND project_id = ?`. Ids that arrive in a request body (stage_id, tag_ids, lead_ids…) are
   checked with `ownedIds()` / `isOwned()` from `server/lib/scope.js`. A leak between workspaces is the worst bug we can ship.
2. **New workspace tables** go into `SCOPED` in `lib/scope.js`, the workspace delete in `routes/projects.js`, backup and restore in
   `lib/backup.js` (with id remapping), and get a case in `test/isolation.test.js`.
3. **New routers** are mounted in `server/index.js` with `resolveProject`, and every route has `requirePermission(...)`.
4. **Schema changes** are a new file in `server/migrations/NNN-name.js` (`id` + `up(db)`) added to `migrations/index.js`. Never edit
   a migration that has been released, and never drop or rename columns without moving the data.
5. **Parameterised SQL only.** Async route handlers are wrapped with `wrap()` from `lib/async.js`. SQL string literals use single quotes.
6. **Audit**: call `logAudit(...)` when user data is created, changed or deleted.
7. **Sending is sacred.** Everything that sends WhatsApp goes through the broadcast runner and the anti-ban engine
   (`lib/waRules.js`, `lib/waGuard.js`). Never add a path that sends around it, and never send real messages from tests.
8. **The AI never sends.** Built-in AI features label, draft and create tasks; a person sends. Text from WhatsApp or the web is
   wrapped as data in prompts (`untrusted()` in `lib/ai.js`).
9. **Frontend** talks to the server only through `client/src/api.js`. Tailwind classes inline, with `dark:` variants for every colour.
10. **Tests**: every new endpoint gets tests (`node --test`, see `server/test/helpers.js`). UI changes get a look in a real browser:
    `scripts/ui-screenshots.mjs` and `scripts/demo-screenshots.mjs` take screenshots headlessly.

## Never commit

`server/*.db*`, `server/baileys_auth/`, `server/wa_media/`, `server/gmaps/jobs_data.json`, `.env`, or any export of real contacts.

## Pull requests

Keep them focused, describe what changed and how you checked it, and include screenshots for UI changes.
