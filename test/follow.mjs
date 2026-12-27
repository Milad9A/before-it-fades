// Usernames, finding people and following them, starting from the last version without all that.
import assert from "node:assert/strict";
import { api, shot, tap, useOldLogin, withApp } from "./browser.mjs";
import { EMAIL, seedVersion, step, until } from "./harness.mjs";

const yesterday = Date.now() - 86_400_000;
const AUDIO = Buffer.from("audio.");
const dream = (n, transcript) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, recordedAt: yesterday - n, status: "transcribed", transcript, audioBytes: AUDIO.length, audio: AUDIO,
});
const DREAMS = [dream(1, "My own."), dream(2, "Luna swam."), dream(3, "Uma flew."), dream(4, "Nobody may read this.")];
const [LUNA, UMA, MAX] = [2, 3, 4];

const prepare = (data) =>
  seedVersion(11, data, DREAMS, [
    `UPDATE accounts SET name = 'Mo', email = '${EMAIL}', salt = 'salt', hash = 'hash'`,
    ...[["Luna", "fox", 1], ["Übermut Uma", "cat", 1], ["Max", "dog", "NULL"]].map(
      ([name, picture, since], i) =>
        `INSERT INTO accounts (id, created_at, name, picture, passkey_user, public_since) VALUES (${i + 2}, 1, '${name}', '${picture}', 'user${i}', ${since})`,
    ),
    ...DREAMS.map(({ id }, i) => `UPDATE dreams SET account_id = ${i + 1}, status = 'tagged', title = 'Dream ${i + 1}', public = 1 WHERE id = '${id}'`),
  ]);

await withApp(8802, async ({ open }) => {
  const me = await open();
  await useOldLogin(me);
  const says = (text) => me.getByText(text).filter({ visible: true }).first().waitFor();
  const status = async (...request) => (await api(me, ...request)).status;
  const found = async (words) => (await api(me, "GET", `public/people?q=${encodeURIComponent(words)}`)).body.people.map(({ account }) => account);
  const feed = async (query) => (await api(me, "GET", `public?${query}`)).body.dreams.map(({ title }) => title);
  const people = () => me.locator("#people li").allTextContents();

  await step("choosing a username", async () => {
    assert.equal((await api(me, "GET", "profile")).body.username, null);
    await tap(me, "Dreams");
    await tap(me, "Profile and settings");
    await me.click("#open-profile");
    for (const [typed, answer] of [["no spaces", "A username has 3 to 20 characters"], ["ab", "A username has"], ["Support", "This username is taken."]]) {
      await me.fill("#username", typed);
      await me.press("#username", "Enter");
      await says(answer);
      assert.equal(await me.inputValue("#username"), typed, "it stays there, to be changed");
    }
    await me.fill("#username", " @Mo_42 ");
    await me.press("#username", "Enter");
    await says("Saved. You’re @mo_42 now.");
    await me.locator("#username-form").scrollIntoViewIfNeeded();
    await shot(me, "username");
    for (const username of [null, 7, "ünal", "a".repeat(21), "<b>hi</b>"]) assert.equal(await status("PATCH", "profile", { username }), 400);
    const { body } = await api(me, "GET", "profile");
    assert.deepEqual([body.username, body.name, body.followers], ["mo_42", "Mo", 0]);
  });

  await step("a username belongs to one account, and a public account keeps one", async () => {
    assert.equal(await status("PATCH", "profile", { username: "" }), 200, "a private one can do without");
    assert.equal(await status("PUT", "profile/public", { public: true }), 409);
    assert.equal(await status("PATCH", "profile", { username: "mo_42" }), 200);
    assert.equal(await status("PUT", "profile/public", { public: true }), 200);
    assert.equal(await status("PATCH", "profile", { username: "" }), 409);
    const joined = await me.evaluate(async () => {
      const body = JSON.stringify({ email: "friend@example.com", key: "k".repeat(43) });
      return (await fetch("/api/join", { method: "POST", body, credentials: "omit" })).status;
    });
    assert.equal(joined, 200);
  });

  await step("only public accounts can be found, by username or name", async () => {
    assert.deepEqual([await found("mo_42"), await found("@MO"), await found("luna"), await found("UNA")], [[1], [1], [LUNA], [LUNA]]);
    assert.deepEqual([await found("übermut"), await found("uma"), await found("max"), await found("%")], [[UMA], [UMA], [], []]);
    await tap(me, "‹ Settings");
    await tap(me, "‹ Dreams");
    await tap(me, "Discover");
    await says("Dream 2");
    await me.fill("#find-people", "max");
    await says("Nobody found.");
    await me.fill("#find-people", "u");
    await until("both are there", async () => (await people()).length === 2);
    assert.equal(await me.locator("#public-dreams .dream").count(), 0);
    await shot(me, "find-people");
  });

  await step("following somebody, and reading only that", async () => {
    await tap(me, "Luna");
    await says("Dream 2");
    await shot(me, "person");
    await tap(me, "Follow");
    await until("I follow Luna", async () => (await me.textContent("#follow")) === "Following");
    await tap(me, "‹ Discover");
    assert.equal(await me.inputValue("#find-people"), "u", "back where I was");
    await me.fill("#find-people", "");
    await says("Dream 3");
    await tap(me, "Following");
    await until("it's only Luna", async () => (await people()).join() === "Luna");
    await says("Dream 2");
    assert.equal(await me.getByText("Dream 3").filter({ visible: true }).count(), 0);
    await shot(me, "following");
    assert.deepEqual([await feed("following=yes"), await feed("")], [["Dream 2"], ["Dream 1", "Dream 2", "Dream 3"]]);
    const { person } = (await api(me, "GET", `public?account=${LUNA}`)).body;
    assert.deepEqual(person, { account: LUNA, name: "Luna", username: null, picture: "fox", following: true });
  });

  await step("the pictures of others stay theirs, also when my own profile is loaded again", async () => {
    const sources = () => me.locator("#discover .face").evaluateAll((faces) => faces.map((face) => new URL(face.src).pathname));
    assert.deepEqual(new Set(await sources()), new Set(["/animal-fox.svg"]));
    await tap(me, "Dreams");
    await tap(me, "Profile and settings");
    await until("my own is shown", async () => (await me.getAttribute("#open-profile img", "src")) === "/animal-owl.svg");
    assert.deepEqual(new Set(await sources()), new Set(["/animal-fox.svg"]));
    await tap(me, "‹ Dreams");
  });

  await step("a private account can't be followed, and neither can I follow myself", async () => {
    assert.deepEqual([await status("PUT", `follows/${MAX}`), await status("PUT", "follows/999"), await status("PUT", "follows/1")], [404, 404, 400]);
    const { body } = await api(me, "GET", `public?account=${MAX}`);
    assert.deepEqual(body, { dreams: [], more: false, person: null });
    assert.equal(await status("PUT", `follows/${LUNA}`), 200, "twice is no problem");
    assert.equal((await api(me, "GET", "public/people?q=")).body.people.length, 1);
  });

  await step("my followers are only a number, and unfollowing works", async () => {
    await tap(me, "Discover");
    await me.locator("#people .byline").click();
    await until("I still follow Luna", async () => (await me.textContent("#follow")) === "Following");
    await tap(me, "Following");
    await until("I don't any more", async () => (await me.textContent("#follow")) === "Follow");
    await tap(me, "‹ Discover");
    await says("You don’t follow anybody yet.");
    await shot(me, "following-nobody");
    assert.deepEqual(await feed("following=yes"), []);
    await tap(me, "Everybody");
    await says("Dream 3");
    await tap(me, "Dreams");
    await tap(me, "Profile and settings");
    await me.click("#open-profile");
    await says("Nobody follows you yet.");
    await tap(me, "See what others see");
    await until("it's my page", async () => (await me.textContent("#discover-title")) === "Mo");
    await says("@mo_42");
    assert.equal(await me.locator("#follow").isVisible(), false);
  });

  await step("following many people in one day stops at some point", async () => {
    const statuses = await me.evaluate(async () => {
      const all = [];
      for (let i = 0; i < 10; i++) all.push(...(await Promise.all(Array.from({ length: 21 }, async () => (await fetch("/api/follows/2", { method: "PUT" })).status))));
      return all;
    });
    assert.ok(statuses.includes(429));
  });
}, prepare);
