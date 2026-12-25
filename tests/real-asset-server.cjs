/* Local integration fixture: real Fastify/MySQL with a fresh owned database and upload dir.
 * Requires TEST_SERVER_ROOT, an installed server repo with .env.test database credentials.
 * Never uses the application's configured database or upload directory.
 */
const path = require("node:path");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const crypto = require("node:crypto");
const serverRoot = process.env.TEST_SERVER_ROOT;
if (!serverRoot)
  throw new Error("TEST_SERVER_ROOT is required for real server integration");
const serverRequire = createRequire(path.join(serverRoot, "package.json"));
serverRequire("dotenv").config({
  path: path.join(serverRoot, ".env.test"),
  override: true,
});
const database = `pyosh_issue404_${crypto.randomBytes(6).toString("hex")}`;
const fixtureRoot = fs.mkdtempSync(
  path.join(
    process.env.TEST_ARTIFACT_ROOT || require("node:os").tmpdir(),
    "issue404-real-",
  ),
);
Object.assign(process.env, {
  NODE_ENV: "development",
  DB_DTBS: database,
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
serverRequire("ts-node").register({
  project: path.join(serverRoot, "tsconfig.json"),
  transpileOnly: true,
});
serverRequire("tsconfig-paths").register({
  baseUrl: serverRoot,
  paths: { "@src/*": ["src/*"], "@test/*": ["test/*"] },
});
let ownerConnection,
  app,
  pool,
  owned = false,
  granted = false;
async function cleanup() {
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
    if (granted) {
      require("node:child_process").execFileSync(
        "docker",
        [
          "exec",
          process.env.TEST_MYSQL_CONTAINER,
          "sh",
          "-c",
          'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "$1"',
          "sh",
          `REVOKE ALL PRIVILEGES ON \`${database}\`.* FROM '${process.env.DB_USER}'@'%';`,
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      granted = false;
    }
  }
  if (ownerConnection) await ownerConnection.end();
}
async function main() {
  ownerConnection = await serverRequire("mysql2/promise").createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PSWD,
  });
  try {
    await ownerConnection.query(`CREATE DATABASE \`${database}\``);
  } catch (error) {
    if (
      !process.env.TEST_MYSQL_CONTAINER ||
      !["ER_DBACCESS_DENIED_ERROR", "ER_ACCESS_DENIED_ERROR"].includes(
        error.code,
      )
    )
      throw error;
    if (!/^[a-zA-Z0-9_]+$/.test(process.env.DB_USER))
      throw new Error("Unsafe test username");
    require("node:child_process").execFileSync(
      "docker",
      [
        "exec",
        process.env.TEST_MYSQL_CONTAINER,
        "sh",
        "-c",
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "$1"',
        "sh",
        `CREATE DATABASE \`${database}\`; GRANT ALL ON \`${database}\`.* TO '${process.env.DB_USER}'@'%';`,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    granted = true;
  }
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
