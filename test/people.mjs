// Several people in one app: joining, that nobody gets at anybody else's things, fair shares, and leaving.
import assert from "node:assert/strict";
import { api, goTo, joinAs, listDreams, logIn, recordFor, register, shot, skipOffer, stored, tap, withApp } from "./browser.mjs";
import { EMAIL, names, PASSWORD, step, until } from "./harness.mjs";

const FRIEND = "friend@example.com";
const KEY = "k".repeat(43);
/** What the stand-in AI finds in every dream. */
const FOUND = ["Anna", "Boat", "Flying", "Happy", "The sea"];
const LABELS = [{ kind: "person", name: "Anna" }, { kind: "place", name: "Attic" }];

await withApp(8799, async ({ url, context, open }) => {
  const phone = () => context.browser().newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const owner = await open();
  const friendsPhone = await phone();
  friendsPhone.setDefaultTimeout(8000);
  const friend = await open(friendsPhone);
  const says = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor();
  const status = async (page, ...request) => (await api(page, ...request)).status;
  const openSettings = async (page) => {
    await tap(page, "Dreams");
    await tap(page, "Profile and settings");
  };
  const logOut = async (page) => {
    await tap(page, "Log out");
    await page.locator("#landing").waitFor();
  };
  /** Straight to the server, from a made-up place. */
  const join = (email, address) =>
    fetch(`${url}/api/join`, {
      method: "POST",
      headers: { origin: url, "cf-connecting-ip": address },
      body: JSON.stringify({ email, key: KEY }),
    });
  /** A dream with six bytes of audio, which says it is this long. */
  const addDream = async (page, durationMs = 1000) => {
    const id = crypto.randomUUID();
    const info = { recordedAt: Date.now() - 60_000, durationMs, audioType: "audio/mp4", audioBytes: 6 };
    assert.equal(await status(page, "PUT", `dreams/${id}`, info), 200);
    const put = await page.evaluate((path) => fetch(path, { method: "PUT", body: "YXVkaW8u" }).then((r) => r.status), `/api/dreams/${id}/parts/0`);
    assert.equal(put, 200);
    assert.equal(await status(page, "POST", `dreams/${id}/complete`), 200);
    return id;
  };
  /** The stand-in AI fails a few times in the beginning. */
  const tagged = (page, id) =>
    until("it's tagged", async () => (await api(page, "POST", `dreams/${id}/process`)).body.status === "tagged");
  let dream;

  await step("who isn't logged in sees what the app is, and can read what is stored", async () => {
    await says(owner, "Catch your dream before it fades.");
    assert.equal(await owner.locator("#nav").isVisible(), false);
    await owner.locator("#landing [data-go=privacy]").click();
    await says(owner, "aren’t end-to-end encrypted");
    await tap(owner, "‹ Back");
    await goTo(owner, "join");
    await owner.fill("#join-email", "half@example.com");
    await shot(owner, "join");
    await tap(owner, "What is stored about you");
    await tap(owner, "‹ Back");
    assert.equal(await owner.inputValue("#join-email"), "half@example.com");
    await tap(owner, "‹ Back");
    await owner.locator("#landing").waitFor();
  });

  await step("a friend joins without any code, and starts with an empty journal", async () => {
    await register(owner);
    dream = await addDream(owner);
    await tagged(owner, dream);
    assert.equal(await status(owner, "PATCH", `dreams/${dream}`, { addLabels: LABELS }), 200);
    assert.equal(await status(owner, "POST", `dreams/${dream}/picture`), 200);

    await goTo(friend, "join");
    await friend.fill("#join-email", EMAIL);
    await friend.fill("#join-password", PASSWORD);
    await tap(friend, "Create account");
    await says(friend, "This email already has an account.");
    await friend.fill("#join-email", FRIEND);
    await tap(friend, "Create account");
    await says(friend, "Log in with Face ID next time?");
    await shot(friend, "offer");
    await skipOffer(friend);
    const { body } = await api(friend, "GET", "profile");
    assert.deepEqual([body.account, body.owner, body.email], [2, false, FRIEND]);
    await tap(friend, "Dreams");
    assert.equal(await friend.locator(".dream").count(), 0);
    assert.deepEqual(await listDreams(friend), []);
  });

  await step("nobody gets at somebody else's dreams, labels, recaps or passkeys", async () => {
    const before = await api(owner, "GET", `dreams/${dream}`);
    const info = { recordedAt: Date.now(), durationMs: 1000, audioType: "audio/mp4", audioBytes: 6 };
    const routes = [
      ["GET", ""], ["PUT", "", info], ["PATCH", "", { title: "Mine" }], ["DELETE", ""],
      ["PUT", "/answers", { labels: LABELS, lucid: true }], ["PUT", "/star", { starred: true }],
      ["DELETE", "/recording"], ["GET", "/similar"], ["GET", "/picture"], ["POST", "/picture"], ["DELETE", "/picture"],
      ["PUT", "/parts/0", "xxxx"], ["GET", "/parts/0"], ["POST", "/complete"], ["POST", "/process"],
    ];
    for (const [method, action, body] of routes) {
      assert.equal(await status(friend, method, `dreams/${dream}${action}`, body), 404, `${method} ${action}`);
    }
    assert.deepEqual((await api(friend, "GET", "labels")).body.labels, []);
    const patterns = (await api(friend, "GET", "patterns?since=0")).body;
    assert.deepEqual([patterns.dreams, patterns.recaps, patterns.labels], [[], [], []]);
    for (const search of ["q=sea", "kind=person&name=Anna", "kind=place&name=Attic"]) {
      assert.deepEqual((await api(friend, "GET", `dreams?${search}`)).body.dreams, [], search);
    }
    const month = new Date().toISOString().slice(0, 7);
    const everything = { from: Date.now() - 20 * 86_400_000, to: Date.now() + 86_400_000 };
    assert.ok((await status(friend, "POST", `recaps/${month}`, everything)) >= 400);
    assert.deepEqual([await status(friend, "GET", "people"), await status(friend, "PUT", "people", { open: false })], [404, 404]);
    assert.equal((await api(friend, "GET", "settings")).body.dreams, 0);

    await api(friend, "PUT", "settings", { keepRecordings: false });
    await api(friend, "PATCH", "profile", { name: "Friend" });
    assert.equal(await status(friend, "DELETE", "dreams"), 200);
    assert.equal((await api(owner, "GET", "settings")).body.keepRecordings, true);
    assert.equal((await api(owner, "GET", "profile")).body.name, "");
    assert.deepEqual(await api(owner, "GET", `dreams/${dream}`), before);
    assert.equal(await status(owner, "GET", `dreams/${dream}/parts/0`), 200);
    assert.equal(await status(owner, "GET", `dreams/${dream}/picture`), 200);
    await api(friend, "PUT", "settings", { keepRecordings: true });
  });

  await step("both can use the same tag, and it stays apart", async () => {
    const id = await addDream(friend);
    await tagged(friend, id);
    assert.deepEqual(names((await listDreams(friend))[0]), FOUND);
    assert.equal((await api(friend, "GET", "dreams?kind=person&name=Anna")).body.dreams.length, 1);
    assert.deepEqual((await api(friend, "GET", `dreams/${id}/similar`)).body.dreams, []);
    assert.equal(await status(friend, "DELETE", `dreams/${id}`), 200);
    assert.deepEqual((await api(friend, "GET", "labels")).body.labels, []);
    assert.deepEqual(names((await listDreams(owner))[0]), ["Anna", "Attic", ...FOUND.slice(1)]);
  });

  await step("the free AI is shared: one person can't use it up, and the owner isn't limited", async () => {
    const minutes = 60_000;
    const processed = async (page, id) => {
      let latest;
      await until("the AI is done", async () => {
        latest = (await listDreams(page)).find((one) => one.id === id);
        return !["saved", "transcribing", "tagging"].includes(latest.status);
      });
      return latest;
    };
    await processed(friend, await addDream(friend, 14 * minutes)); // about 660 of 600 neurons, but it was the last one
    const waiting = await processed(friend, await addDream(friend, 2 * minutes));
    assert.match(waiting.error, /Your share of today’s free AI is used up/);
    assert.equal(waiting.transcript, null);
    const longest = await processed(friend, await addDream(friend, 60 * minutes));
    assert.equal(longest.transcript, null);
    const own = await processed(owner, await addDream(owner, 14 * minutes));
    const second = await processed(owner, await addDream(owner, 14 * minutes));
    for (const { error } of [own, second]) assert.ok(!/share/.test(error ?? ""));
  });

  await step("thirty dreams a day are enough for one person", async () => {
    const info = { recordedAt: Date.now(), durationMs: 1000, audioType: "audio/mp4", audioBytes: 6 };
    const tries = await friend.evaluate(async (info) => {
      const start = () => fetch(`/api/dreams/${crypto.randomUUID()}`, { method: "PUT", body: JSON.stringify(info) });
      return Promise.all(Array.from({ length: 40 }, async () => (await start()).status));
    }, info);
    assert.deepEqual([tries.filter((s) => s === 200).length, tries.filter((s) => s === 429).length], [26, 14]);
    await tap(friend, "Record");
    await recordFor(friend, 600);
    await says(friend, "It uploads tomorrow");
    assert.equal((await stored(friend)).recordings, 1);
    assert.equal(await status(owner, "PUT", `dreams/${crypto.randomUUID()}`, info), 200);
  });

  await step("two people on one phone: what waits on it goes to the right one", async () => {
    await friendsPhone.clearCookies(); // the login ran out before it could be uploaded
    await friend.reload();
    await says(friend, "Log in to upload.");
    await recordFor(friend, 600, ["Family"]);
    await says(friend, "2 dreams are safe on this phone.");
    await tap(friend, "Log in");
    await logIn(friend);
    await skipOffer(friend);
    await says(friend, "Tap and talk");
    await tap(friend, "Dreams");
    await until("the owner's dreams are shown", async () => (await friend.locator(".dream").count()) === 3);
    assert.equal((await stored(friend)).recordings, 2, "they still wait for the friend");
    assert.equal((await listDreams(owner)).length, 3);
    await tap(friend, "Profile and settings");
    await until("the owner's profile is shown", async () => (await friend.textContent("#profile-email")) === EMAIL);
    await logOut(friend);
    await logIn(friend, FRIEND);
    await skipOffer(friend);
    await until("the friend's dreams are there again", async () => (await listDreams(friend)).length === 3);
    await says(friend, "2 dreams are safe on this phone.");
  });

  await step("the owner sees how many there are, and can close the app for new ones", async () => {
    await owner.reload();
    await openSettings(owner);
    await says(owner, "Accounts: 2 of 100, yours included.");
    await owner.locator("#people-note").scrollIntoViewIfNeeded();
    await shot(owner, "friends");
    await owner.click("#joining");
    await says(owner, "Nobody new can join.");
    const refused = await join("late@example.com", "192.0.2.7");
    assert.deepEqual([refused.status, (await refused.json()).error], [403, "New accounts are closed at the moment."]);
    await owner.click("#joining");
    await says(owner, "Anybody with the link can join.");
    await owner.click("#open-profile");
    await says(owner, "Face ID");
    assert.equal(await owner.locator("#delete-account").isVisible(), false);
    assert.equal(await status(owner, "DELETE", "account"), 409);
  });

  await step("one connection can only create a few accounts a day, and an email address only one", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => join(`many${i}@example.com`, "192.0.2.8")));
    const count = (wanted) => results.filter((response) => response.status === wanted).length;
    assert.deepEqual([count(200), count(429)], [5, 3]);
    const same = await Promise.all(["Same@example.com", "same@example.com "].map((email) => join(email, "192.0.2.9")));
    assert.deepEqual(same.map((response) => response.status).sort(), [200, 409]);
    for (const email of ["nothing", "", 7, null]) assert.equal((await join(email, "192.0.2.10")).status, 400);
  });

  await step("deleting an account takes everything with it, and nothing of anybody else", async () => {
    const [cookie] = await friendsPhone.cookies();
    await openSettings(friend);
    assert.equal(await friend.locator("#people").isVisible(), false);
    await friend.click("#open-profile");
    await friend.locator("#delete-account").scrollIntoViewIfNeeded();
    await shot(friend, "leave");
    await tap(friend, "Delete my account");
    await tap(friend, "Tap again: account and dreams are gone for good");
    await friend.locator("#landing").waitFor();
    assert.deepEqual(await stored(friend), { recordings: 0, chunks: 0 });
    assert.deepEqual(await friend.evaluate(() => Object.keys(localStorage)), []);
    const session = await fetch(`${url}/api/session`, { headers: { cookie: `${cookie.name}=${cookie.value}` } });
    assert.equal(session.status, 401);
    await logIn(friend, FRIEND);
    await says(friend, "The email or the password isn’t right.");
    assert.equal((await listDreams(owner)).length, 3);
    assert.equal(await status(owner, "GET", `dreams/${dream}/parts/0`), 200);

    await tap(friend, "‹ Back");
    await joinAs(friend, FRIEND);
    const { body } = await api(friend, "GET", "profile");
    assert.ok(body.account > 7, "a number is never used twice");
    assert.deepEqual([body.name, await listDreams(friend)], ["", []]);
  });
});
