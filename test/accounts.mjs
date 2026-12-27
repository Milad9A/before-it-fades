// Opens the database of the last version with only one account, with everything in it, in the current version.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { RECORDINGS_MIGRATIONS, TEXT_MIGRATIONS } from "../src/worker/schema.ts";
import { call, EMAIL, makeDataDir, names, OLD_PASSKEY, seedVersion1, step, withServer } from "./harness.mjs";

const LAST = 9;
const KEY = "k".repeat(43);
const [SEA, SCHOOL, EXAMPLE] = Array.from({ length: 3 }, () => crypto.randomUUID());
const AUDIO = Buffer.from("not really audio, but it has to survive");
const recordedAt = Date.now() - 86_400_000;
const month = new Date(recordedAt).toISOString().slice(0, 7);
const dream = { recordedAt, status: "transcribed", audioBytes: AUDIO.length, audio: AUDIO };

const data = await makeDataDir();
seedVersion1(data, [
  { ...dream, id: SEA, transcript: "Anna and I swam." },
  { ...dream, id: SCHOOL, recordedAt: recordedAt - 1, transcript: "An exam." },
  { ...dream, id: EXAMPLE, recordedAt: recordedAt - 2, transcript: "Made up." },
]);
const sha = (text) => createHash("sha256").update(text).digest("base64url");
const run = (database, statements) => {
  const file = join(data, `${database}.sql`);
  writeFileSync(file, statements.map((sql) => `${sql};\n`).join(""));
  execFileSync("npx", ["wrangler", "d1", "execute", database, "--local", "--yes", "-c", "test/wrangler.jsonc", "--persist-to", data, "--file", file]);
};
const upTo = (migrations, last) =>
  migrations.slice(1, last).flatMap((list, index) => [...list, `INSERT INTO schema_migrations (version) VALUES (${index + 2})`]);
run("recordings", upTo(RECORDINGS_MIGRATIONS, RECORDINGS_MIGRATIONS.length));
run("text", [
  ...upTo(TEXT_MIGRATIONS, LAST),
  `UPDATE account SET name = 'Luna', picture = 'fox', email = '${EMAIL}', salt = 'salt', hash = '${sha(`salt:${KEY}`)}'`,
  `UPDATE dreams SET status = 'tagged', title = 'Swimming', starred = 1, vividness = 4, lucid = 1 WHERE id = '${SEA}'`,
  `UPDATE dreams SET status = 'tagged', title = 'Exam' WHERE id = '${SCHOOL}'`,
  `UPDATE dreams SET status = 'tagged', title = 'Example', example = 1 WHERE id = '${EXAMPLE}'`,
  `INSERT INTO labels (id, kind, name) VALUES (3, 'person', 'Anna'), (5, 'place', 'The sea'), (8, 'place', 'School')`,
  `INSERT INTO dream_labels VALUES ('${SEA}', 3), ('${SEA}', 5), ('${SCHOOL}', 3), ('${SCHOOL}', 8)`,
  `INSERT INTO recaps VALUES ('${month}', ${recordedAt - 9}, ${recordedAt + 9}, ${recordedAt}, 2, 'You swam.', '${SEA}', 'Wet.')`,
  `INSERT INTO settings VALUES ('keep_recordings', 'no')`,
  `INSERT INTO reminders VALUES ('https://web.push.apple.com/mine', 'https://example.com', '07:00', 'Europe/Berlin', NULL)`,
  `INSERT INTO login_attempts VALUES ('somewhere', 1)`,
  `INSERT INTO used_setup_codes VALUES ('used', 1)`,
]);

await withServer(8800, data, async (url) => {
  const api = async (...args) => (await call(url, ...args)).body;

  await step("everything belongs to the first account now, and nothing is missing", async () => {
    // Several requests at once, because the app sends them that way and all of them find the old tables.
    const [profile, { dreams }, { labels }, patterns, storage] = await Promise.all([
      api("GET", "profile"), api("GET", "dreams"), api("GET", "labels"), api("GET", "patterns?since=0"), api("GET", "settings"),
    ]);
    assert.deepEqual([profile.account, profile.owner, profile.name, profile.picture, profile.email], [1, true, "Luna", "fox", EMAIL]);
    assert.deepEqual(profile.passkeys.map(({ id }) => id), [OLD_PASSKEY]);
    assert.deepEqual(dreams.map(({ id, title }) => [id, title]), [[SEA, "Swimming"], [SCHOOL, "Exam"], [EXAMPLE, "Example"]]);
    assert.deepEqual(dreams.map(names), [["Anna", "The sea"], ["Anna", "School"], []]);
    assert.deepEqual([dreams[0].starred, dreams[0].vividness, dreams[0].lucid, dreams[2].example], [true, 4, true, true]);
    assert.equal(labels[0].name, "Anna");
    assert.equal(labels.length, 3);
    assert.deepEqual(patterns.recaps.map(({ text, month }) => [text, month]), [["You swam.", month]]);
    assert.deepEqual([storage.dreams, storage.recordings, storage.examples, storage.keepRecordings], [3, 3, 1, false]);
    assert.deepEqual(Buffer.from(await api("GET", `dreams/${SEA}/parts/0`), "base64"), AUDIO);
  });

  await step("the password still works, and the reminder is still on", async () => {
    assert.deepEqual(await api("POST", "login", { email: EMAIL, key: KEY }), { account: 1 });
    assert.equal((await call(url, "POST", "login", { email: EMAIL, key: "x".repeat(43) })).status, 403);
    assert.deepEqual(await api("POST", "reminder/try", { endpoint: "https://web.push.apple.com/mine" }), { sent: true });
  });

  await step("the new tables work: tags, a deleted dream, and the settings", async () => {
    const added = await api("PATCH", `dreams/${EXAMPLE}`, { addLabels: [{ kind: "person", name: "anna" }, { kind: "theme", name: "New" }] });
    assert.deepEqual(names(added), ["Anna", "New"], "the same tag, however it's written");
    assert.equal((await call(url, "DELETE", `dreams/${SCHOOL}`)).status, 200);
    assert.deepEqual((await api("GET", "labels")).labels.map(({ name }) => name).sort(), ["Anna", "New", "The sea"]);
    assert.deepEqual((await api("GET", "patterns?since=0")).recaps, [], "the recap told about the deleted dream");
    assert.equal((await api("PUT", "settings", { keepRecordings: true })).keepRecordings, true);
  });

  await step("the next account gets the next number, and can't touch the passkey or the reminder of the first", async () => {
    const response = await fetch(`${url}/api/join`, {
      method: "POST",
      headers: { origin: url },
      body: JSON.stringify({ email: "friend@example.com", key: KEY }),
    });
    assert.deepEqual(await response.json(), { account: 2 });
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const asSecond = async (method, path, body) =>
      (await fetch(`${url}/api/${path}`, { method, headers: { origin: url, cookie }, body: body && JSON.stringify(body) })).status;
    const reminder = { endpoint: "https://web.push.apple.com/mine" };
    assert.equal(await asSecond("GET", "profile"), 200);
    await asSecond("DELETE", `passkeys/${OLD_PASSKEY}`);
    await asSecond("DELETE", "reminder", reminder);
    assert.equal(await asSecond("POST", "reminder/try", reminder), 404);
    assert.equal(await asSecond("DELETE", "account"), 200);
    assert.deepEqual((await api("GET", "profile")).passkeys.map(({ id }) => id), [OLD_PASSKEY]);
    assert.deepEqual(await api("POST", "reminder/try", reminder), { sent: true });
  });
});
