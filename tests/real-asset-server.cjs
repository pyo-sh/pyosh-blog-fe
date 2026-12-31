/* Local integration fixture: real Fastify/MySQL with a fresh owned database and upload dir.
 * Requires an installed TEST_SERVER_ROOT and explicit TEST_DB_* fixture credentials.
 * Uses its own randomly named database and temporary upload directory.
 */
const path = require("node:path");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const crypto = require("node:crypto");
const serverRoot = process.env.TEST_SERVER_ROOT;
if (!serverRoot)
  throw new Error("TEST_SERVER_ROOT is required for real server integration");
const serverRequire = createRequire(path.join(serverRoot, "package.json"));
for (const key of [
  "TEST_DB_HOST",
  "TEST_DB_PORT",
  "TEST_DB_USER",
  "TEST_DB_PASSWORD",
]) {
  if (!process.env[key])
    throw new Error(`${key} is required for real server integration`);
}
const database = `pyosh_issue416_${crypto.randomBytes(6).toString("hex")}`;
const originalCwd = process.cwd();
const fixtureRoot = fs.mkdtempSync(
  path.join(
    process.env.TEST_ARTIFACT_ROOT || require("node:os").tmpdir(),
    "issue416-real-",
  ),
);
Object.assign(process.env, {
  NODE_ENV: "development",
  DB_HOST: process.env.TEST_DB_HOST,
  DB_PORT: process.env.TEST_DB_PORT,
  DB_USER: process.env.TEST_DB_USER,
  DB_PSWD: process.env.TEST_DB_PASSWORD,
  DB_DTBS: database,
  SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
  LOGIN_SUCCESS_PATH: "/manage",
  LOGIN_FAILURE_PATH: "/manage/login",
  SERVER_PORT: "6212",
  CLIENT_PROTOCOL: "http",
  CLIENT_HOST: "127.0.0.1",
  CLIENT_PORT: "6211",
  UPLOAD_DIR: path.join(fixtureRoot, "uploads"),
  ASSET_PUBLIC_BASES:
    "http://127.0.0.1:6212,http://127.0.0.1:6211/api,http://127.0.0.1:6211",
});
delete process.env.SESSION_COOKIE_DOMAIN;
process.chdir(fixtureRoot); // no local .env files can override the isolated database
let ownerConnection,
  app,
  pool,
  owned = false;
async function cleanup() {
  try {
    if (app) {
      app.server.closeAllConnections();
      await app.close();
    } else if (pool) await pool.end();
    if (ownerConnection && owned) {
      // Inspect the exact disposable target before cleanup. Never interpolate a configured DB name.
      const [tables] = await ownerConnection.query(
        `SHOW TABLES FROM \`${database}\``,
      );
      console.log(
        `Cleaning owned integration DB ${database}: ${tables.length} tables`,
      );
      await ownerConnection.query(`DROP DATABASE \`${database}\``);
      owned = false;
    }
    if (ownerConnection) await ownerConnection.end();
  } finally {
    process.chdir(originalCwd);
    if (process.env.TEST_KEEP_ARTIFACTS !== "1") {
      const entries = fs.readdirSync(fixtureRoot);
      console.log(
        `Cleaning owned fixture directory ${fixtureRoot} (${entries.length} entries)`,
      );
      fs.rmSync(fixtureRoot, { recursive: true });
    }
  }
}
async function main() {
  serverRequire("ts-node").register({
    project: path.join(serverRoot, "tsconfig.json"),
    transpileOnly: true,
  });
  serverRequire("tsconfig-paths").register({
    baseUrl: serverRoot,
    paths: { "@src/*": ["src/*"], "@test/*": ["test/*"] },
  });
  ownerConnection = await serverRequire("mysql2/promise").createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PSWD,
  });
  await ownerConnection.query(`CREATE DATABASE \`${database}\``);
  owned = true;
  const client = serverRequire(path.join(serverRoot, "src/db/client.ts"));
  pool = client.connection;
  await serverRequire("drizzle-orm/mysql2/migrator").migrate(client.db, {
    migrationsFolder: path.join(serverRoot, "drizzle"),
  });
  const seed = serverRequire(path.join(serverRoot, "test/helpers/seed.ts"));
  await seed.seedAdmin();
  await seed.seedCategory({ name: "Real category", slug: "real-category" });
  app = await serverRequire(path.join(serverRoot, "src/app.ts")).buildApp();
  // Fault injection changes only this disposable DB, while requests use real route handlers.
  app.post("/__test/expire-assets", async () => {
    await pool.query(
      "UPDATE asset_tb SET expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE retention_status = 'temporary'",
    );
    return { ok: true };
  });
  await app.listen({ host: "127.0.0.1", port: 6212 });
  console.log(
    `Real asset fixture ready; isolated DB=${database}, artifacts=${fixtureRoot}`,
  );
}
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    cleanup()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
main().catch(async (error) => {
  console.error(error.message);
  await cleanup();
  process.exit(1);
});
