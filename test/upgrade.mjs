// Opens the database of the first version, with dreams in it, in the current version of the app.
import assert from "node:assert/strict";
import { call, EMAIL, makeDataDir, names, OLD_PASSKEY, seedVersion1, step, until, withServer } from "./harness.mjs";

const [DREAM, SILENT, FAILED, STUCK] = Array.from({ length: 4 }, () => crypto.randomUUID());
const AUDIO = Buffer.from("not really audio, but it has to survive");
const audioBytes = AUDIO.length;
const recordedAt = Date.now() - 5 * 3_600_000;

const data = await makeDataDir();
seedVersion1(data, [
  { id: DREAM, recordedAt, status: "transcribed", transcript: "A pig made me fly. I ate it.", audioBytes, audio: AUDIO },
  { id: SILENT, recordedAt: recordedAt + 1, status: "transcribed", transcript: "", audioBytes },
  { id: FAILED, recordedAt: recordedAt + 2, status: "failed", transcript: null, error: "3040: Capacity", audioBytes },
  { id: STUCK, recordedAt: recordedAt + 3, status: "transcribing", transcript: null, audioBytes, audio: AUDIO },
]);

await withServer(8791, data, async (url) => {
  const list = async () => (await call(url, "GET", "dreams")).body.dreams;

  await step("the login and every dream are still there", async () => {
    // Several requests at once, because the app sends them that way and all of them find the old tables.
    const lists = await Promise.all([list(), list(), list()]);
    for (const dreams of lists) assert.deepEqual(dreams.map(({ id }) => id), [STUCK, FAILED, SILENT, DREAM]);
    const [, , silent, old] = lists[0];
    assert.equal(old.transcript, "A pig made me fly. I ate it.");
    assert.equal(old.recordedAt, recordedAt);
    assert.deepEqual([old.title, old.labels, old.retry], [null, [], true]);
    assert.deepEqual([old.starred, old.vividness, old.lucid, old.audioParts], [false, null, false, 1]);
    assert.equal(silent.retry, false, "there is nothing to tag without a text");
  });

  await step("an account from before there were passwords gets one, and stays logged in", async () => {
    const { body: before } = await call(url, "GET", "profile");
    const passkey = { id: OLD_PASSKEY, createdAt: before.passkeys[0].createdAt, current: true };
    assert.deepEqual(before, { account: 1, name: "", picture: "owl", email: null, public: false, username: null, followers: 0, needsPassword: false, passkeys: [passkey] });
    const login = { email: EMAIL, key: "k".repeat(43) };
    const logIn = () => call(url, "POST", "login", login);
    assert.equal((await logIn()).status, 403);
    assert.match((await call(url, "DELETE", `passkeys/${OLD_PASSKEY}`)).body.error, /only way to log in/);
    const { body: after } = await call(url, "PUT", "profile/login", login);
    assert.deepEqual(after, { ...before, email: EMAIL, needsPassword: true });
    assert.equal((await call(url, "GET", "session")).status, 200);
    assert.equal((await logIn()).status, 200);
    assert.deepEqual((await call(url, "DELETE", `passkeys/${OLD_PASSKEY}`)).body.passkeys, []);
    assert.equal((await call(url, "GET", "session")).status, 200);
  });

  await step("the recording is unchanged", async () => {
    const { body } = await call(url, "GET", `dreams/${DREAM}/parts/0`);
    assert.deepEqual(Buffer.from(body, "base64"), AUDIO);
  });

  await step("an old dream gets its title and tags", async () => {
    await call(url, "POST", `dreams/${DREAM}/process`); // the stand-in AI fails the first time
    await call(url, "POST", `dreams/${DREAM}/process`);
    await until("it's tagged", async () => (await list()).at(-1).status === "tagged");
    const old = (await list()).at(-1);
    assert.equal(old.title, "Over the Sea");
    assert.equal(old.transcript, "A pig made me fly. I ate it.");
    assert.deepEqual(names(old), ["Anna", "Boat", "Flying", "Happy", "The sea"]);
  });

  await step("a dream that was cut off too often can be tried by hand", async () => {
    const [stuck] = await list();
    assert.deepEqual([stuck.status, stuck.error, stuck.retry], ["failed", "The AI was cut off several times.", false]);
    await call(url, "POST", `dreams/${STUCK}/process`); // the stand-in AI fails the first time
    const { body } = await call(url, "POST", `dreams/${STUCK}/process`);
    assert.deepEqual([body.status, body.title], ["tagged", "Over the Sea"]);
    assert.match(body.transcript, new RegExp(`${audioBytes} bytes`));
  });

  await step("a text typed by hand gets a title and tags too", async () => {
    const typed = await call(url, "PATCH", `dreams/${FAILED}`, { transcript: " Typed by hand. " });
    assert.deepEqual([typed.body.status, typed.body.transcript], ["transcribed", "Typed by hand."]);
    const { body } = await call(url, "POST", `dreams/${FAILED}/process`);
    assert.deepEqual([body.status, body.title, body.transcript], ["tagged", "Over the Sea", "Typed by hand."]);
  });

  await step("the app from before this version can't overwrite anything", async () => {
    const edit = { title: "", transcript: "", labels: [] };
    assert.equal((await call(url, "PATCH", `dreams/${DREAM}`, edit)).status, 409);
    assert.equal((await list()).at(-1).transcript, "A pig made me fly. I ate it.");
  });
});
