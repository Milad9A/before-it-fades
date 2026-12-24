// Opens the database of the first version, with dreams in it, in the current version of the app.
import assert from "node:assert/strict";
import { call, makeDataDir, names, seedVersion1, step, until, withServer } from "./harness.mjs";

const [DREAM, SILENT, FAILED] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const AUDIO = Buffer.from("not really audio, but it has to survive");
const audioBytes = AUDIO.length;
const recordedAt = Date.now() - 5 * 3_600_000;

const data = await makeDataDir();
seedVersion1(data, [
  { id: DREAM, recordedAt, status: "transcribed", transcript: "A pig made me fly. I ate it.", audioBytes, audio: AUDIO },
  { id: SILENT, recordedAt: recordedAt + 1, status: "transcribed", transcript: "", audioBytes },
  { id: FAILED, recordedAt: recordedAt + 2, status: "failed", transcript: null, error: "3040: Capacity", audioBytes },
]);

await withServer(8791, data, async (url) => {
  const list = async () => (await call(url, "GET", "dreams")).body.dreams;

  await step("the login and every dream are still there", async () => {
    // Several requests at once, because the app sends them that way and all of them find the old tables.
    const lists = await Promise.all([list(), list(), list()]);
    for (const dreams of lists) assert.deepEqual(dreams.map(({ id }) => id), [FAILED, SILENT, DREAM]);
    const [, silent, old] = lists[0];
    assert.equal(old.transcript, "A pig made me fly. I ate it.");
    assert.equal(old.recordedAt, recordedAt);
    assert.deepEqual([old.title, old.labels, old.retry], [null, [], true]);
    assert.deepEqual([old.starred, old.vividness, old.lucid, old.audioParts], [false, null, false, 1]);
    assert.equal(silent.retry, false, "there is nothing to tag without a text");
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
});
