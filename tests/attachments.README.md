# Editor attachment regression checks (#404)

Run from the client repository or issue worktree.

- `pnpm test:attachments`: parser, destination ranges, queue concurrency/order, partial retries, cancellation/late results, incomplete fences, shared image/link definitions, URL alias recovery, structured errors and XHR request/response validation.
- `PLAYWRIGHT_CHANNEL=chrome pnpm test:attachments:browser`: local mock API; immediate 11-file uploads, 7-file partial failure, 6-file removal/undo, typing/tab changes, save lock/failure, >31-second fence, session thumbnail choices and no permanent-endpoint fallback.
- `PLAYWRIGHT_CHANNEL=chrome ASSET_TEST_PROXY_PREFIX=/api pnpm test:attachments:browser`: same-origin browser proxy variant.
- `PLAYWRIGHT_CHANNEL=chrome pnpm test:asset-url:browser`: existing editor/public rendering and permanent management upload regression.

## Actual Fastify / MySQL integration

`TEST_SERVER_ROOT=/absolute/path/to/server PLAYWRIGHT_CHANNEL=chrome pnpm test:attachments:integration`

The server checkout must include #130/#132 with its dependencies installed and a working `.env.test`. The fixture reads test database connection credentials but creates its own random `pyosh_issue404_*` database and a unique temporary upload directory. It runs the real migrations, seeds an admin/category, and starts Fastify in development mode with real authentication, session credentials, CSRF, CORS, multipart handling and static image delivery. It never truncates or migrates the configured application/test database.

If the local test user cannot create a database, explicitly set `TEST_MYSQL_CONTAINER=dev-mysql` (or your local MySQL Docker container). The fixture uses that container's root environment to create/grant only its random database, then drops the inspected database and revokes its grant on shutdown. Temporary uploads/logs remain in the printed fixture artifact directory for inspection.

The browser checks temporary upload exclusion from management, real 409 expiry details, targeted file reselection/removal, local thumbnail upload, atomic save/publish, permanent list visibility, requery, and decoding of public images. The fixture-only `/__test/expire-assets` route changes expiration in this disposable database; all application requests use the real server routes. An omitted CSRF token must return 403.

Repeat with `ASSET_TEST_PROXY_PREFIX=/api` to exercise the same-origin browser proxy. Internal Next.js fetches still use the real absolute API URL. Each run uses a unique post slug to avoid public fetch cache reuse between disposable databases. This is local real-server integration, not production-release verification.
