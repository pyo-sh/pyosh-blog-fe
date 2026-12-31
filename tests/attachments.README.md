# Editor attachment regression checks

Run from the client issue worktree.

- `pnpm test:attachments` checks CodeMirror range history, insertion order, cancellation, legacy Markdown recovery and the save snapshot.
- `PLAYWRIGHT_CHANNEL=chrome pnpm test:attachments:browser` checks the editor with a mock API, including held saves, formatting shortcuts, late responses, retry, tab switches, thumbnail selection and nested Markdown.
- Add `ASSET_TEST_PROXY_PREFIX=/api` for the same-origin browser proxy. The default uses separate API and browser origins.
- `PLAYWRIGHT_CHANNEL=chrome pnpm test:attachments:hydration` checks incoming post values in a mounted Storybook form.
- `PLAYWRIGHT_CHANNEL=chrome pnpm test:asset-url:browser` checks public image rendering and the permanent management uploader.

## Fastify and MySQL integration

Run `PLAYWRIGHT_CHANNEL=chrome pnpm test:attachments:integration` with these environment variables:

| Variable                           | Value                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| `TEST_SERVER_ROOT`                 | Absolute path to the server checkout with #130 and #132 and installed dependencies  |
| `TEST_DB_HOST`, `TEST_DB_PORT`     | MySQL fixture host and port                                                         |
| `TEST_DB_USER`, `TEST_DB_PASSWORD` | MySQL fixture credentials with permission to create and drop the generated database |

The fixture creates a fresh database and temporary uploads directory, runs the server migrations, and seeds a local admin and category. It checks temporary upload and manager visibility, rejected requests without a CSRF header, targeted expiration recovery, atomic promotion on save, public requery and decoded images. Run again with `ASSET_TEST_PROXY_PREFIX=/api` for the proxy path. The configurations share ports 6211 and 6212, so run them sequentially.

Set `TEST_KEEP_ARTIFACTS=1` to retain the temporary upload directory for inspection.
