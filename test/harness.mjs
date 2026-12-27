// Starts the real server with a local database, for one test script.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RECORDINGS_MIGRATIONS, TEXT_MIGRATIONS } from "../src/worker/schema.ts";

export const EMAIL = "dreamer@example.com";
export const PASSWORD = "sheep over the fence";
export const makeDataDir = () => mkdtemp(join(tmpdir(), "before-it-fades-"));

/** Runs the test with a server, and cleans up afterwards. Every test script needs its own port. */
export async function withServer(port, data, test) {
  const url = `http://localhost:${port}`;
  let log = "";
  const addToLog = (text) => (log += text);
  const server = spawn(
    "npx",
    [
      "wrangler", "dev", "-c", "test/wrangler.jsonc", "--port", `${port}`, "--inspector-port", `${port + 1000}`,
      "--persist-to", data,
    ],
    { detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [server.stdout, server.stderr]) stream.on("data", addToLog);
  try {
    await until("the server starts", async () => {
      if (server.exitCode !== null) throw new Error("The server stopped.");
      return (await fetch(url).catch(() => null))?.ok;
    }, 40_000);
    await test(url, addToLog);
    console.log("\nAll good.");
  } catch (error) {
    console.error(error, "\n--- server log ---\n", log.slice(-3000));
    process.exitCode = 1;
  } finally {
    if (server.exitCode === null) process.kill(-server.pid);
    await rm(data, { recursive: true, force: true });
  }
}

export async function step(name, work) {
  const start = Date.now();
  await work();
  console.log(`✓ ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
}

export async function until(what, check, timeout = 10_000) {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting until ${what}`);
}

export const names = (dream) => dream.labels.map(({ name }) => name).sort();

export const OLD_PASSKEY = "b2xkLXBhc3NrZXk";
export const TOKEN = "a-session-from-the-first-version";

/** Fills a new database the way the first version of the app left it, with a passkey and a login. */
export function seedVersion1(data, dreams = []) {
  const execute = (database, ...extra) =>
    execFileSync("npx", [
      "wrangler", "d1", "execute", database, "--local", "--yes", "-c", "test/wrangler.jsonc", "--persist-to", data, ...extra,
    ]);
  const text = (value) => (value === null ? "NULL" : `'${value}'`);
  const hash = createHash("sha256").update(TOKEN).digest("base64url");
  execute("text", "--file", join("test", "version-1-text.sql"));
  execute("recordings", "--file", join("test", "version-1-recordings.sql"));
  execute("text", "--command", [
    `INSERT INTO credentials VALUES ('${OLD_PASSKEY}', 'unused', 0, '[]', ${Date.now() - 86_400_000});`,
    `INSERT INTO sessions VALUES ('${hash}', ${Date.now() + 90 * 86_400_000});`,
    ...dreams.map(({ id, recordedAt, status, transcript, error = null, audioBytes }) =>
      `INSERT INTO dreams VALUES ('${id}', ${recordedAt}, 10000, '${status}', ${recordedAt}, ${text(transcript)}, 'en',
        ${text(error)}, 5, 'audio/mp4', ${audioBytes});`),
  ].join(" "));
  const recorded = dreams.filter(({ audio }) => audio);
  if (recorded.length === 0) return;
  execute("recordings", "--command", recorded.map(({ id, audio }) =>
    `INSERT INTO recording_parts VALUES ('${id}', 0, '${audio.toString("base64")}');`).join(" "));
}

/** The same, but brought up to a later version of the text database, and then changed with these statements. */
export function seedVersion(last, data, dreams, statements) {
  seedVersion1(data, dreams);
  const run = (database, all) => {
    const file = join(data, `${database}.sql`);
    writeFileSync(file, all.map((sql) => `${sql};\n`).join(""));
    execFileSync("npx", ["wrangler", "d1", "execute", database, "--local", "--yes", "-c", "test/wrangler.jsonc", "--persist-to", data, "--file", file]);
  };
  const upTo = (migrations, last) =>
    migrations.slice(1, last).flatMap((list, index) => [...list, `INSERT INTO schema_migrations (version) VALUES (${index + 2})`]);
  run("recordings", upTo(RECORDINGS_MIGRATIONS, RECORDINGS_MIGRATIONS.length));
  run("text", [...upTo(TEXT_MIGRATIONS, last), ...statements]);
}

/** Calls the server directly, with the login from the first version. */
export async function call(url, method, path, body) {
  const headers = { origin: url, cookie: `__Host-session=${TOKEN}` };
  const response = await fetch(`${url}/api/${path}`, { method, headers, body: typeof body === "object" ? JSON.stringify(body) : body });
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
}
