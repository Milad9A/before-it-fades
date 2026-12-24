// Everything that happens to a dream after it is saved.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { api, listDreams, recordFor, register, shot, stored, tap, withApp } from "./browser.mjs";
import { call, names, OLD_PASSKEY, seedVersion1, step, until } from "./harness.mjs";

const test = async ({ url, data, open }) => {
  const page = await open();
  const partStatus = (id) => page.evaluate((id) => fetch(`/api/dreams/${id}/parts/0`).then((r) => r.status), id);

  await step("three dreams to work with", async () => {
    await register(page);
    for (let hoursAgo = 3; hoursAgo > 0; hoursAgo--) {
      await page.evaluate(async (recordedAt) => {
        const path = `/api/dreams/${crypto.randomUUID()}`;
        const info = { recordedAt, durationMs: 9000, audioType: "audio/mp4", audioBytes: 30_000 };
        await fetch(path, { method: "PUT", body: JSON.stringify(info) });
        await fetch(`${path}/parts/0`, { method: "PUT", body: btoa("x".repeat(30_000)) });
        await fetch(`${path}/complete`, { method: "POST" });
      }, Date.now() - hoursAgo * 3_600_000);
    }
    await until("they are tagged", async () => {
      const unfinished = (await listDreams(page)).filter(({ status }) => status !== "tagged");
      for (const { id } of unfinished) await api(page, "POST", `dreams/${id}/process`);
      return unfinished.length === 0;
    });
  });

  /** Changes what the server says about the newest dream. */
  const pretend = (changes) =>
    page.route("**/api/dreams?*", async (route) => {
      const body = await (await route.fetch()).json();
      Object.assign(body.dreams[0], changes);
      await route.fulfill({ json: body });
    });
  const stopPretending = () => page.unroute("**/api/dreams?*");

  await step("an edit doesn't undo what arrived in the meantime", async () => {
    const [before] = await listDreams(page);
    await pretend({ status: "transcribing", title: null, transcript: null, labels: [] });
    await tap(page, "Dreams");
    await page.getByText("Writing it down…").click();
    await page.evaluate(() => (document.querySelector("#dream h1").dataset.mark = "yes"));
    await page.waitForTimeout(4500);
    assert.equal(await page.locator("#dream h1[data-mark]").count(), 1, "the page isn't redrawn while nothing changes");
    await tap(page, "Edit");
    await page.getByLabel("Title").fill("My own title");
    await tap(page, "Sad");
    await stopPretending();
    await tap(page, "Save");
    await page.getByRole("heading", { name: "My own title" }).waitFor();
    const [after] = await listDreams(page);
    assert.equal(after.transcript, before.transcript);
    assert.deepEqual([after.title, names(after)], ["My own title", [...names(before), "Sad"].sort()]);
    await tap(page, "Edit");
    await tap(page, "Sad");
    await tap(page, "Save");
    await until("it's removed again", async () => !names((await listDreams(page))[0]).includes("Sad"));
    await tap(page, "‹ Dreams");
  });

  await step("the app carries on with an unfinished dream, but not more than once a minute", async () => {
    let asked = 0;
    await page.route("**/process", (route) => (asked++, route.fulfill({ status: 500, body: "{}" })));
    await pretend({ status: "transcribed", retry: true });
    const lookAgain = async () => {
      await tap(page, "Record");
      await tap(page, "Dreams");
      await page.waitForTimeout(400);
      return asked;
    };
    assert.deepEqual([await lookAgain(), await lookAgain()], [1, 1]);
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 61_000;
    });
    assert.equal(await lookAgain(), 2);
    await page.unroute("**/process");
    await stopPretending();
    await page.reload();
    await page.locator("#capture-title", { hasText: "Tap and talk" }).waitFor();
  });

  await step("everything about a dream can be edited, and the AI leaves it alone afterwards", async () => {
    await tap(page, "Dreams");
    await page.locator(".open").first().click();
    await tap(page, "Edit");
    await page.getByLabel("Title").fill("Über den Wolken");
    await page.getByLabel("Dream", { exact: true }).fill("Ich flog mit Zoë.\n100% wahr.");
    await page.getByRole("button", { name: "Remove Boat" }).click();
    await tap(page, "Calm");
    for (const name of ["2", "4", "I knew I was dreaming"]) await tap(page, name);
    await page.getByLabel("Add a person").fill("  zoë ");
    await page.getByLabel("Add a person").press("Enter");
    await page.getByLabel("Add a tag").fill("clouds"); // typed, but not added before saving
    await shot(page, "edit");
    await tap(page, "Save");
    await page.getByRole("heading", { name: "Über den Wolken" }).waitFor();
    const [{ id }] = await listDreams(page);
    const { body: dream } = await api(page, "POST", `dreams/${id}/process`);
    assert.equal(dream.title, "Über den Wolken");
    assert.deepEqual([dream.vividness, dream.lucid], [4, true]);
    assert.equal(dream.transcript, "Ich flog mit Zoë.\n100% wahr.");
    assert.deepEqual(names(dream), ["Anna", "Calm", "Clouds", "Flying", "Happy", "The sea", "Zoë"]);
  });

  await step("dreams can be found by word, person, place and tag", async () => {
    const all = (await listDreams(page)).length;
    const find = async (query) => (await api(page, "GET", `dreams?${new URLSearchParams(query)}`)).body.dreams.length;
    assert.equal(await find({ q: "über" }), 1);
    assert.equal(await find({ q: "WOLKEN zoë" }), 1, "every word counts, whatever its case");
    assert.equal(await find({ q: "wolken boat" }), 0);
    assert.equal(await find({ q: "100%" }), 1);
    assert.equal(await find({ q: "theme" }), 0, "only names are searched, not how they are stored");
    assert.equal(await find({ kind: "person", name: "zoë" }), 1);
    assert.equal(await find({ kind: "place", name: "Zoë" }), 0);
    assert.equal(await find({ kind: "person", name: "Anna" }), all);

    await tap(page, "‹ Dreams");
    await page.fill("#search", "wolken");
    await until("the list shrinks", async () => (await page.locator(".dream").count()) === 1);
    await shot(page, "search");
    await page.fill("#search", "nothing like this");
    await page.getByText("Nothing found.").waitFor();
    await page.fill("#search", "");
    await until("the list is back", async () => (await page.locator(".dream").count()) === all);
    await page.locator(".dream .chip", { hasText: "Zoë" }).click();
    await until("the filter works", async () => (await page.locator(".dream").count()) === 1);
    await page.getByRole("button", { name: "Stop filtering by Zoë" }).click();
    await until("the list is back", async () => (await page.locator(".dream").count()) === all);
    await shot(page, "journal");
  });

  await step("a dream can be starred, and its recording deleted without the text", async () => {
    await page.locator(".headline", { hasText: "Über den Wolken" }).click();
    await tap(page, "☆ Star");
    await page.getByRole("button", { name: "★ Starred" }).waitFor();
    await shot(page, "dream");
    await tap(page, "Delete recording");
    await tap(page, "Tap again: only the text stays");
    await page.getByText("recording deleted").waitFor();
    assert.equal(await page.getByRole("button", { name: "Listen" }).count(), 0);
    const [dream] = await listDreams(page);
    assert.deepEqual([dream.starred, dream.audioParts, dream.title], [true, 0, "Über den Wolken"]);
    assert.equal(await partStatus(dream.id), 404);
  });

  await step("deleting a dream takes two separate taps", async () => {
    await tap(page, "‹ Dreams");
    const before = await listDreams(page);
    await page.locator(".open").nth(1).click();
    await page.getByRole("button", { name: "Delete dream" }).dblclick();
    await page.waitForTimeout(300);
    assert.equal((await listDreams(page)).length, before.length, "a double tap by accident does nothing");
    await tap(page, "Tap again to delete for good");
    await until("it's gone", async () => (await page.locator(".dream").count()) === before.length - 1);
    assert.equal(await partStatus(before[1].id), 404);
    assert.equal((await listDreams(page)).length, before.length - 1);
  });

  await step("the export holds every dream and recording", async () => {
    await tap(page, "Settings");
    await tap(page, "Export everything");
    const download = page.waitForEvent("download");
    await tap(page, "Save the file");
    await shot(page, "settings");
    const path = join(data, "export.zip");
    await (await download).saveAs(path);
    execFileSync("unzip", ["-tq", path]);
    const { dreams } = JSON.parse(execFileSync("unzip", ["-p", path, "dreams.json"]));
    const files = execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).trim().split("\n");
    assert.equal(dreams.length, (await listDreams(page)).length);
    assert.deepEqual(files.sort(), ["dreams.json", "dreams.txt", dreams[1].recording].sort());
    assert.deepEqual([dreams[0].recording, dreams[0].starred, dreams[0].vividness], [null, true, 4]);
    const text = execFileSync("unzip", ["-p", path, "dreams.txt"], { encoding: "utf8" });
    assert.match(text, /Über den Wolken[^]*Vividness: 4 of 5\nLucid: yes\nStarred: yes[^]*Over the Sea[^]*People: Anna/);
  });

  await step("keeping recordings can be turned off and on", async () => {
    const keep = page.getByRole("switch", { name: "Keep recordings" });
    await page.getByText("1 recording: ").waitFor();
    await keep.click();
    await page.getByText("A new recording is deleted once its text is ready").waitFor();
    await shot(page, "settings");
    assert.equal((await api(page, "GET", "settings")).body.keepRecordings, false);
    await keep.click();
    await page.getByText("the oldest recordings go first").waitFor();
    assert.equal((await api(page, "GET", "settings")).body.recordings, 1, "existing recordings stay");
  });

  await step("another device's passkey can be removed, and is logged out", async () => {
    assert.equal((await call(url, "GET", "session")).status, 200);
    const [other, mine] = (await api(page, "GET", "passkeys")).body.passkeys;
    assert.deepEqual([other.id, other.current, mine.current], [OLD_PASSKEY, false, true]);
    assert.equal((await api(page, "DELETE", `passkeys/${mine.id}`)).status, 409, "you can't lock yourself out");
    // This login is from before the app remembered which passkey was used.
    assert.equal((await call(url, "DELETE", `passkeys/${mine.id}`)).status, 409);
    assert.equal(await page.locator("#passkeys li").count(), 2);
    await tap(page, "Remove");
    await tap(page, "Tap again to remove");
    await until("it's gone", async () => (await page.locator("#passkeys li").count()) === 1);
    await shot(page, "passkeys");
    assert.equal((await call(url, "GET", "session")).status, 401);
    assert.equal((await api(page, "GET", "session")).status, 200);
  });

  await step("deleting everything also clears what is still waiting on the phone", async () => {
    await tap(page, "‹ Dreams");
    await tap(page, "Record");
    await page.route("**/complete", (route) => route.fulfill({ status: 500, body: "{}" }));
    await recordFor(page, 1200, ["Friend"]);
    await until("it waits", async () => (await stored(page)).recordings === 1);
    await tap(page, "Dreams");
    await tap(page, "Settings");
    await tap(page, "Delete everything");
    await tap(page, "Tap again: every dream is gone for good");
    await page.getByText("Everything is deleted.").waitFor();
    await page.unroute("**/complete");
    assert.deepEqual(await stored(page), { recordings: 0, chunks: 0 });
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), ["has-logged-in"]);
    assert.deepEqual((await api(page, "GET", "labels")).body.labels, []);
    await tap(page, "‹ Dreams");
    await page.getByText("No dreams yet.").waitFor();
    assert.equal(await page.locator(".dream").count(), 0);
  });
};

await withApp(8792, test, seedVersion1);
