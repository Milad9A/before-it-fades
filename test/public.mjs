// Private and public accounts, starting from the last version without them.
import assert from "node:assert/strict";
import { api, listDreams, register, shot, tap, useOldLogin, withApp } from "./browser.mjs";
import { EMAIL, seedVersion, step, until } from "./harness.mjs";

const HOUR = 3_600_000;
const yesterday = Date.now() - 24 * HOUR;
const [SEA, EXAM, SECRET, EXAMPLE] = Array.from({ length: 4 }, () => crypto.randomUUID());
const AUDIO = Buffer.from("audio.");
const dream = { recordedAt: yesterday, status: "transcribed", audioBytes: AUDIO.length, audio: AUDIO };
const DREAMS = [
  { ...dream, id: SEA, transcript: "Anna and I swam under a green sky." },
  { ...dream, id: EXAM, recordedAt: yesterday - 1, transcript: "An exam in a language I do not know." },
  { ...dream, id: SECRET, recordedAt: yesterday - 2, transcript: "Something about my boss." },
  { ...dream, id: EXAMPLE, recordedAt: yesterday - 3, transcript: "Made up." },
];

const prepare = (data) =>
  seedVersion(10, data, DREAMS, [
    `UPDATE accounts SET name = 'Luna', picture = 'fox', email = '${EMAIL}', salt = 'salt', hash = 'hash'`,
    `UPDATE sessions SET account_id = 1`,
    `UPDATE dreams SET account_id = 1, status = 'tagged', title = 'A Green Sky' WHERE id = '${SEA}'`,
    `UPDATE dreams SET account_id = 1, status = 'tagged', title = 'The Exam' WHERE id = '${EXAM}'`,
    `UPDATE dreams SET account_id = 1, status = 'tagged', title = 'My Boss' WHERE id = '${SECRET}'`,
    `UPDATE dreams SET account_id = 1, status = 'tagged', title = 'Example', example = 1 WHERE id = '${EXAMPLE}'`,
    `INSERT INTO labels (id, account_id, kind, name) VALUES (1, 1, 'person', 'Anna')`,
    `INSERT INTO dream_labels VALUES ('${SEA}', 1)`,
    `INSERT INTO settings VALUES ('joining', 'closed')`,
    `INSERT INTO used_setup_codes VALUES ('used', 1)`,
  ]);

await withApp(8801, async ({ url, context, open }) => {
  const me = await open();
  await useOldLogin(me);
  const other = await context.browser().newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  other.setDefaultTimeout(8000);
  const friend = await open(other);
  const says = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor();
  const status = async (page, ...request) => (await api(page, ...request)).status;
  /** The titles that the friend gets from the server. */
  const shared = async (query = "") => (await api(friend, "GET", `public${query}`)).body.dreams.map(({ title }) => title);
  const openProfile = async () => {
    await tap(me, "Dreams");
    await tap(me, "Profile and settings");
    await me.click("#open-profile");
    await me.locator("#private").waitFor();
  };
  const isPublic = async () => (await api(me, "GET", "profile")).body.public;
  let fresh;

  await step("every account is private at first, also the ones from before, and anybody can join", async () => {
    assert.equal(await isPublic(), false);
    await register(friend, "friend@example.com");
    assert.equal((await api(friend, "GET", "profile")).body.public, false);
    assert.equal(await status(me, "POST", `dreams/${SEA}/picture`), 200);
    assert.deepEqual(await shared(), []);
    assert.equal(await status(friend, "GET", `public/picture/${SEA}`), 404);
    await tap(friend, "Discover");
    await says(friend, "Nobody shares their dreams yet.");
    await shot(friend, "discover-empty");
    assert.equal((await fetch(`${url}/api/public`)).status, 401, "only for people with an account");
    assert.equal(await me.locator("#capture-public").isVisible(), false);
  });

  await step("going public asks first, and then only shares new dreams", async () => {
    await openProfile();
    await tap(me, "Public");
    await says(me, "Choose a username first.");
    assert.equal(await status(me, "PUT", "profile/public", { public: true }), 409, "the server wants one as well");
    await me.fill("#username", "@Luna_Moon");
    await me.press("#username", "Enter");
    await says(me, "Everybody with an account can then read the dreams that you share");
    assert.equal(await me.inputValue("#username"), "luna_moon");
    assert.equal(await me.getAttribute("#private", "aria-pressed"), "true", "it's still private while the app asks");
    await me.locator("#go-public").scrollIntoViewIfNeeded();
    await shot(me, "go-public");
    await tap(me, "Stay private");
    await says(me, "Only you can read your dreams.");
    assert.equal(await isPublic(), false);
    await tap(me, "Public");
    await tap(me, "Share new dreams from now on");
    await says(me, "You decide for each dream");
    await shot(me, "is-public");
    assert.equal(await isPublic(), true);
    assert.deepEqual(await shared(), []);
    assert.ok((await listDreams(me)).every((dream) => !dream.public));
  });

  await step("a new dream is shared, but not in the first hour, and not one from before", async () => {
    const upload = async (recordedAt) => {
      const id = crypto.randomUUID();
      const info = { recordedAt, durationMs: 1000, audioType: "audio/mp4", audioBytes: AUDIO.length };
      assert.equal(await status(me, "PUT", `dreams/${id}`, info), 200);
      await me.evaluate(([path, body]) => fetch(path, { method: "PUT", body }), [`/api/dreams/${id}/parts/0`, AUDIO.toString("base64")]);
      assert.equal(await status(me, "POST", `dreams/${id}/complete`), 200);
      await until("it's tagged", async () => (await api(me, "POST", `dreams/${id}/process`)).body.status === "tagged");
      return (await api(me, "GET", `dreams/${id}`)).body;
    };
    fresh = await upload(Date.now());
    assert.equal(fresh.public, true);
    assert.equal((await upload(yesterday)).public, false, "it waited on the phone since before the account was public");
    assert.deepEqual(await shared(), []);
    await tap(me, "‹ Settings");
    await tap(me, "‹ Dreams");
    await tap(me, "Record");
    await says(me, "Your account is public.");
    await shot(me, "capture-public");
  });

  await step("older dreams can be shared too, except for examples and what was kept private", async () => {
    await api(me, "PUT", `dreams/${SECRET}/public`, { public: false });
    await openProfile();
    await tap(me, "Private");
    await until("it's private", async () => !(await isPublic()));
    assert.equal((await api(me, "GET", `dreams/${fresh.id}`)).body.public, false, "nothing stays shared by itself");
    await tap(me, "Public");
    await tap(me, "Share my older dreams too");
    await until("it's public", isPublic);
    assert.deepEqual(await shared(), ["A Green Sky", "The Exam"]);
    await api(me, "PUT", `dreams/${EXAMPLE}/public`, { public: true });
    assert.deepEqual(await shared(), ["A Green Sky", "The Exam"]);
    assert.deepEqual([await shared("?account=1"), await shared("?account=2")], [["A Green Sky", "The Exam"], []]);
    assert.deepEqual(await shared(`?before=${yesterday}`), ["The Exam"]);
  });

  await step("others get the dream, the name and the picture, and nothing else", async () => {
    const [first] = (await api(friend, "GET", "public")).body.dreams;
    const { pictureBytes, ...rest } = first;
    assert.ok(pictureBytes > 0);
    assert.deepEqual(rest, {
      id: SEA, recordedAt: yesterday, title: "A Green Sky", transcript: DREAMS[0].transcript, lucid: false,
      labels: [{ kind: "person", name: "Anna" }], person: { account: 1, name: "Luna", username: "luna_moon", picture: "fox", following: false },
    });
    assert.equal(await status(friend, "GET", `public/picture/${SEA}`), 200);
    for (const id of [EXAM, SECRET, EXAMPLE, fresh.id]) assert.equal(await status(friend, "GET", `public/picture/${id}`), 404);
    for (const path of ["", "/parts/0", "/similar", "/picture"]) assert.equal(await status(friend, "GET", `dreams/${SEA}${path}`), 404, path);
    for (const [method, path, body] of [["PATCH", "", { title: "Mine" }], ["PUT", "/public", { public: false }], ["DELETE", ""]]) {
      assert.equal(await status(friend, method, `dreams/${SEA}${path}`, body), 404, method);
    }
    assert.equal((await api(friend, "GET", "dreams?q=green")).body.dreams.length, 0, "their own search only finds their own");
    assert.equal(await status(friend, "GET", "public/photo/1"), 404, "an animal is no photo");
    await api(me, "PATCH", "profile", { picture: `/9j/${"A".repeat(40)}` });
    assert.equal((await api(friend, "GET", "public")).body.dreams[0].person.picture, "photo");
    assert.equal(await status(friend, "GET", "public/photo/1"), 200);
    await api(me, "PATCH", "profile", { picture: "fox" });
  });

  await step("reading them in Discover, and everything of one person", async () => {
    await tap(friend, "Record");
    await tap(friend, "Discover");
    await says(friend, "A Green Sky");
    await shot(friend, "discover");
    await friend.locator("#public-dreams").getByText("A Green Sky", { exact: true }).click();
    await friend.locator("#public-dream .transcript").waitFor();
    await until("the picture is there", () => friend.$eval("#public-dream .picture", (image) => image.naturalWidth > 0));
    await shot(friend, "public-dream");
    await tap(friend, "‹ Discover");
    await friend.locator("#public-dreams").getByText("The Exam", { exact: true }).click();
    await friend.locator("#public-dream .byline").click();
    await until("it's Luna's page", async () => (await friend.textContent("#discover-title")) === "Luna");
    await says(friend, "The Exam");
    await shot(friend, "discover-person");
    await tap(friend, "‹ Discover");
    await until("it's everybody again", async () => (await friend.textContent("#discover-title")) === "Discover");
  });

  await step("one dream can be kept private with a tap", async () => {
    await tap(me, "‹ Settings");
    await tap(me, "‹ Dreams");
    await me.locator("#dreams").getByText("A Green Sky", { exact: true }).click();
    const toggle = me.getByRole("switch", { name: "Others can read this" });
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await toggle.scrollIntoViewIfNeeded();
    await shot(me, "dream-shared");
    await toggle.click();
    await says(me, "Only you can read this dream.");
    assert.deepEqual(await shared(), ["The Exam"]);
    assert.equal(await status(friend, "GET", `public/picture/${SEA}`), 404);
    await toggle.click();
    await says(me, "From an hour after you told it");
    assert.deepEqual(await shared(), ["A Green Sky", "The Exam"]);
    await tap(me, "‹ Dreams");
  });

  await step("going back to private hides everything at once", async () => {
    await openProfile();
    await tap(me, "See what others see");
    await until("it's my own page", async () => (await me.textContent("#discover-title")) === "Luna");
    await openProfile();
    await tap(me, "Private");
    await says(me, "Only you can read your dreams.");
    assert.deepEqual([await shared(), await shared("?account=1")], [[], []]);
    assert.equal(await status(friend, "GET", `public/picture/${SEA}`), 404);
    await tap(me, "‹ Settings");
    await tap(me, "‹ Dreams");
    await me.locator("#dreams").getByText("A Green Sky", { exact: true }).click();
    await me.locator("#dream .transcript").waitFor();
    assert.equal(await me.getByRole("switch", { name: "Others can read this" }).count(), 0);
    await tap(me, "‹ Dreams");
  });

  await step("the first account is like any other: it can be deleted, and nothing of it stays public", async () => {
    await api(me, "PUT", "profile/public", { public: true, older: true });
    assert.equal((await shared()).length > 0, true);
    await openProfile();
    await tap(me, "Delete my account");
    await tap(me, "Tap again: account and dreams are gone for good");
    await me.locator("#landing").waitFor();
    assert.deepEqual(await shared(), []);
    assert.equal(await status(friend, "GET", "profile"), 200);
  });
}, prepare);
