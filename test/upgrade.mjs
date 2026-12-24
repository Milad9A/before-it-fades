// Opens the database of the first version, with dreams in it, in the current version of the app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { makeDataDir, names, step, until, withServer } from "./harness.mjs";

const TOKEN = "a-session-from-the-first-version";
const DREAM = crypto.randomUUID();
const SILENT = crypto.randomUUID();
const FAILED = crypto.randomUUID();
const AUDIO = Buffer.from("not really audio, but it has to survive");
const hour = 3_600_000;
const recordedAt = Date.now() - 5 * hour;

const data = await makeDataDir();
const seed = (database, extra) =>
  execFileSync("npx", [
    "wrangler", "d1", "execute", database, "--local", "--yes", "-c", "test/wrangler.jsonc", "--persist-to", data, ...extra,
  ]);
seed("text", ["--file", join("test", "version-1-text.sql")]);
seed("recordings", ["--file", join("test", "version-1-recordings.sql")]);

const hash = createHash("sha256").update(TOKEN).digest("base64url");
const dream = (id, age, status, transcript, error) =>
  `INSERT INTO dreams VALUES ('${id}', ${recordedAt + age}, 10000, '${status}', ${recordedAt + age}, ${transcript}, 'en', ${error}, 5,
   'audio/mp4', ${AUDIO.length});`;
seed("text", ["--command", [
  `INSERT INTO sessions VALUES ('${hash}', ${Date.now() + 90 * 24 * hour});`,
  dream(DREAM, 0, "transcribed", "'A pig made me fly. I ate it.'", "NULL"),
  dream(SILENT, 1, "transcribed", "''", "NULL"),
  dream(FAILED, 2, "failed", "NULL", "'3040: Capacity'"),
].join(" ")]);
seed("recordings", ["--command", `INSERT INTO recording_parts VALUES ('${DREAM}', 0, '${AUDIO.toString("base64")}');`]);

await withServer(8791, data, async (url) => {
  const api = async (method, path) => {
    const headers = { origin: url, cookie: `__Host-session=${TOKEN}` };
    const response = await fetch(`${url}/api/${path}`, { method, headers });
    assert.ok(response.ok, `${method} ${path}: ${response.status}`);
    return response;
  };
  const list = async () => (await (await api("GET", "dreams")).json()).dreams;

  await step("the login and every dream are still there", async () => {
    // Several requests at once, because the app sends them that way and all of them find the old tables.
    const lists = await Promise.all([list(), list(), list()]);
    for (const dreams of lists) assert.deepEqual(dreams.map(({ id }) => id), [FAILED, SILENT, DREAM]);
    const [, silent, old] = lists[0];
    assert.equal(old.transcript, "A pig made me fly. I ate it.");
    assert.equal(old.recordedAt, recordedAt);
    assert.deepEqual([old.title, old.labels, old.retry], [null, [], true]);
    assert.equal(silent.retry, false, "there is nothing to tag without a text");
  });

  await step("the recording is unchanged", async () => {
    const part = await (await api("GET", `dreams/${DREAM}/parts/0`)).text();
    assert.deepEqual(Buffer.from(part, "base64"), AUDIO);
  });

  await step("an old dream gets its title and tags", async () => {
    await api("POST", `dreams/${DREAM}/process`); // the stand-in AI fails the first time
    await api("POST", `dreams/${DREAM}/process`);
    await until("it's tagged", async () => (await list()).at(-1).status === "tagged");
    const old = (await list()).at(-1);
    assert.equal(old.title, "Over the Sea");
    assert.equal(old.transcript, "A pig made me fly. I ate it.");
    assert.deepEqual(names(old), ["Anna", "Boat", "Flying", "Happy", "The sea"]);
  });
});
