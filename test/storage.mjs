// Which recordings are kept, and which ones make room for new ones.
import assert from "node:assert/strict";
import { call, makeDataDir, seedVersion1, step, until, withServer } from "./harness.mjs";

const [OLDEST, OLD] = [crypto.randomUUID(), crypto.randomUUID()];
const AUDIO = Buffer.from("audio.");
const MB = 1_000_000;
const recordedAt = Date.now() - 9 * 3_600_000;

// Only the sizes are large: each of these says that it takes up 200 MB in the database.
const data = await makeDataDir();
seedVersion1(data, [
  { id: OLDEST, recordedAt, status: "transcribed", transcript: "The oldest dream.", audioBytes: 150 * MB, audio: AUDIO },
  { id: OLD, recordedAt: recordedAt + 1, status: "transcribed", transcript: "An old dream.", audioBytes: 150 * MB, audio: AUDIO },
]);

await withServer(8793, data, async (url) => {
  const api = (...args) => call(url, ...args);
  const find = async (id) => (await api("GET", "dreams")).body.dreams.find((dream) => dream.id === id);
  const hasAudio = async (id) => (await api("GET", `dreams/${id}/parts/0`)).status === 200;
  const start = async (audioBytes, id = crypto.randomUUID()) => {
    const info = { recordedAt: Date.now(), durationMs: 1000, audioType: "audio/mp4", audioBytes };
    return { id, status: (await api("PUT", `dreams/${id}`, info)).status };
  };
  const upload = async (between = async () => {}) => {
    const { id } = await start(AUDIO.length);
    await between(id);
    await api("PUT", `dreams/${id}/parts/0`, AUDIO.toString("base64"));
    assert.equal((await api("POST", `dreams/${id}/complete`)).status, 200);
    return id;
  };

  await step("the storage that is used", async () => {
    const { body } = await api("GET", "settings");
    assert.deepEqual([body.dreams, body.recordings, body.recordingBytes], [2, 2, 400 * MB]);
    assert.equal(body.keepRecordings, true);
    assert.ok(body.textBytes > 0);
  });

  await step("nothing is deleted while there is room", async () => {
    assert.equal((await start(36 * MB)).status, 200); // 48 MB in the database, so 448 of 450
    assert.ok((await hasAudio(OLDEST)) && (await hasAudio(OLD)));
  });

  await step("the oldest recording without a star makes room, and its text stays", async () => {
    assert.equal((await api("PUT", `dreams/${OLDEST}/star`, { starred: true })).body.starred, true);
    assert.equal((await start(36 * MB)).status, 200);
    assert.ok(await hasAudio(OLDEST));
    assert.equal(await hasAudio(OLD), false);
    const { transcript, audioParts } = await find(OLD);
    assert.deepEqual([transcript, audioParts], ["An old dream.", 0]);
  });

  await step("if only starred and unfinished ones are left, the new dream waits on the phone", async () => {
    for (let i = 0; i < 3; i++) assert.equal((await start(36 * MB)).status, 200);
    const refused = await start(36 * MB);
    assert.equal(refused.status, 507);
    assert.ok(await hasAudio(OLDEST));
    assert.equal((await api("PUT", `dreams/${OLDEST}/star`, { starred: false })).status, 200);
    assert.equal((await start(36 * MB, refused.id)).status, 200, "it fits after removing the star");
    assert.equal(await hasAudio(OLDEST), false);
  });

  await step("with keeping turned off, a recording goes only once its text is there", async () => {
    assert.equal((await api("PUT", "settings", { keepRecordings: false })).body.keepRecordings, false);
    const id = await upload();
    await until("the stand-in AI fails, as it does the first time", async () => (await find(id)).status === "failed");
    assert.ok(await hasAudio(id));
    assert.equal((await api("DELETE", `dreams/${id}/recording`)).status, 409, "it's all there is of this dream");
    const { transcript, audioParts } = (await api("POST", `dreams/${id}/process`)).body;
    assert.match(transcript, /flying over the sea/);
    assert.equal(audioParts, 0);
    assert.equal(await hasAudio(id), false);
  });

  await step("a star keeps the recording anyway", async () => {
    const id = await upload((id) => api("PUT", `dreams/${id}/star`, { starred: true }));
    await until("it's tagged", async () => (await find(id)).status === "tagged");
    assert.equal((await api("POST", `dreams/${id}/process`)).body.audioParts, 1);
    assert.ok(await hasAudio(id));
  });

  await step("everything can be deleted, and the app works afterwards", async () => {
    assert.equal((await api("DELETE", "dreams")).status, 200);
    const { body } = await api("GET", "settings");
    assert.deepEqual([body.dreams, body.recordings, body.recordingBytes], [0, 0, 0]);
    assert.equal(body.keepRecordings, false, "settings and the login stay");
    const id = await upload();
    await until("a new dream is tagged", async () => (await find(id))?.status === "tagged");
  });

  await step("a picture never costs a recording", async () => {
    assert.equal((await api("DELETE", "dreams")).status, 200);
    await api("PUT", "settings", { keepRecordings: true });
    const id = await upload();
    await until("it's tagged", async () => (await find(id)).status === "tagged");
    for (let i = 0; i < 9; i++) assert.equal((await start(36 * MB)).status, 200);
    assert.equal((await start(13_499_940)).status, 200); // now fewer than 80 bytes are left
    assert.equal((await api("POST", `dreams/${id}/picture`)).status, 507);
    assert.ok(await hasAudio(id));
    assert.equal((await find(id)).pictureBytes, 0);
  });
});
