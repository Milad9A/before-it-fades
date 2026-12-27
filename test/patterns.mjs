// The patterns page: the month, its recap, the connections and what keeps coming back.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { api, listDreams, shot, tap, useOldLogin, withApp } from "./browser.mjs";
import { call, seedVersion1, step, until } from "./harness.mjs";

const now = new Date();
/** A morning in this month, or in an earlier one. */
const morning = (monthsAgo, day) => new Date(now.getFullYear(), now.getMonth() - monthsAgo, day, 7, 15).getTime();
const monthName = (monthsAgo) =>
  new Date(morning(monthsAgo, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric" });
const label = (kind, name) => ({ kind, name });

const make = (recordedAt, title, transcript, labels, more = {}) =>
  ({ id: crypto.randomUUID(), recordedAt, title, transcript, labels, more, status: "tagged", audioBytes: 10 });
const [ANNA, SEA, SCARED, FLYING, BOAT] = [
  label("person", "Anna"), label("place", "The sea"), label("feeling", "Scared"), label("theme", "Flying"), label("object", "Boat"),
];
const lastMonth = Array.from({ length: 8 }, (_, index) =>
  make(
    morning(1, 2 + index * 2),
    index === 3 ? "The Pig Pilot" : `Last month ${index + 1}`,
    index === 3 ? "A very strange flight." : "We were flying.",
    [FLYING, ...(index < 5 ? [ANNA, SCARED] : []), ...(index % 4 === 0 ? [BOAT] : [])],
    { lucid: index === 0, vividness: index < 2 ? index + 4 : null },
  ));
const before = Array.from({ length: 6 }, (_, index) =>
  make(morning(2, 10 + index), `Before ${index + 1}`, index === 0 ? "Something unspeakable." : "At the sea.", [SEA]));
const today = make(Date.now() - 1000, "This morning", "Not much.", [SEA]);
const FAILED = {
  ...make(morning(3, 5), null, null, []), status: "failed", error: "3040: Capacity", audio: Buffer.from("not really audio"),
};
const dreams = [...lastMonth, ...before, today, FAILED];

const test = async ({ url, data, open }) => {
  const page = await open();
  const row = (name) => page.locator("#patterns .row", { hasText: name });
  const card = page.locator("#patterns .card");
  const goBack = async (name) => {
    for (let tries = 0; !(await card.getByRole("heading", { name }).isVisible()); tries++) {
      assert.ok(tries < 5, `${name} can't be found`);
      await page.getByRole("button", { name: "Earlier month" }).click();
    }
  };

  await step("a journal with a history", async () => {
    await Promise.all(dreams.filter(({ title }) => title).map(async ({ id, title, labels, more }) => {
      const { status } = await call(url, "PATCH", `dreams/${id}`, { title, addLabels: labels, ...more });
      assert.equal(status, 200);
    }));
    await useOldLogin(page);
  });

  await step("with a weak signal it says that it's loading, and offers another try", async () => {
    const held = [];
    await page.route("**/api/patterns*", (route) => void held.push(route));
    await tap(page, "Patterns");
    await page.locator("#patterns").getByText("Loading…").waitFor();
    await until("the request is on its way", () => held.length > 0);
    await held[0].abort();
    await page.locator("#patterns").getByText("No connection.").waitFor();
    await page.unroute("**/api/patterns*");
    await tap(page, "Try again");
    await card.waitFor();
    assert.equal(await page.locator("#patterns-status").innerText(), "");
    await tap(page, "Record");
  });

  await step("a month that is over gets its recap by itself, once", async () => {
    let written = 0;
    page.on("request", (request) => (written += request.url().includes("/api/recaps/") ? 1 : 0));
    await tap(page, "Patterns");
    await card.waitFor();
    await goBack(monthName(1));
    await page.getByText(/^Dreams on 8 of \d\d nights$/).waitFor();
    await page.getByText("You told 8 dreams and kept flying.").waitFor();
    await card.getByText("The Pig Pilot").waitFor();
    await card.getByText("A pig was the pilot.").waitFor();
    for (const fact of ["People: Anna 5×", "Feelings: Scared 5×", "Themes and things: Flying 8×, Boat 2×", "Lucid: 1×", "Vividness: 4.5 of 5 on average"]) {
      await card.getByText(fact, { exact: true }).waitFor();
    }
    assert.equal(await card.locator(".calendar .lit").count(), 8);
    await shot(page, "patterns-month");
    await tap(page, "Dreams");
    await tap(page, "Patterns");
    await page.waitForTimeout(500);
    assert.equal(await card.getByText("You told 8 dreams and kept flying.").count(), 1);
    assert.equal(written, 1, "the recap is kept");
  });

  await step("a tap on a day or on the strangest dream opens it, and the way back leads here", async () => {
    await card.getByRole("button", { name: /^Day 2, one dream: Last month 1$/ }).click();
    await page.getByRole("heading", { name: "Last month 1" }).waitFor();
    await tap(page, "‹ Patterns");
    await card.getByRole("button", { name: /Strangest dream/ }).click();
    await page.getByRole("heading", { name: "The Pig Pilot" }).waitFor();
    await tap(page, "‹ Patterns");
    await card.waitFor();
  });

  await step("without any allowance left it says so, and works later", async () => {
    await goBack(monthName(2));
    await card.getByText("Today’s free AI allowance is used up.").waitFor();
    await api(page, "PATCH", `dreams/${before[0].id}`, { transcript: "Something nice." });
    await tap(page, "Write my recap");
    await card.getByText("You told 6 dreams and kept flying.").waitFor();
    assert.equal(await card.getByText("Strangest dream").count(), 0, "the AI named a dream that doesn't exist");
  });

  await step("connections and recurring things lead to their dreams", async () => {
    await page.getByRole("button", { name: "All 5 of your dreams with Anna made you feel scared." }).waitFor();
    await row("Flying").waitFor();
    assert.equal(await row("Flying").locator(".count").innerText(), "8");
    const boxes = await row("Flying").locator(".strip span").evaluateAll((all) => all.map(({ title }) => Number(title.split(": ")[1])));
    assert.deepEqual([boxes.length, boxes.reduce((a, b) => a + b)], [13, 8]);
    await tap(page, "12 months");
    await until("a box is a month", async () => (await row("Flying").locator(".strip span").count()) === 12);
    assert.equal(await row("Flying").locator(".strip .level-3").count(), 1);
    await page.getByRole("heading", { name: "What keeps coming back" }).scrollIntoViewIfNeeded();
    await shot(page, "patterns-recurring");

    await tap(page, "Dreams");
    await page.fill("#search", "nothing like this"); // must not hide what a tap in Patterns shows
    await page.getByText("Nothing found.").waitFor();
    await tap(page, "Patterns");
    await row("Anna").click();
    await until("only Anna's dreams are listed", async () => (await page.locator(".dream").count()) === 5);
    await page.getByRole("button", { name: "Stop filtering by Anna" }).click();
  });

  await step("a dream opened from here can be tried again, even if the journal doesn't list it", async () => {
    await page.fill("#search", "nothing like this");
    await page.getByText("Nothing found.").waitFor();
    await tap(page, "Patterns");
    await goBack(monthName(3));
    await card.getByRole("button", { name: /^Day 5, / }).click();
    await tap(page, "Try again"); // the stand-in AI fails the first time
    await page.getByText("No text yet: 3040").waitFor();
    await tap(page, "Try again");
    await page.locator(".transcript", { hasText: "I was flying over the sea" }).waitFor();
    await tap(page, "‹ Patterns");
  });

  await step("deleting a dream also deletes the recap that may tell about it", async () => {
    for (let month = 0; month < 2; month++) await page.getByRole("button", { name: "Later month" }).click();
    await card.getByRole("button", { name: /Strangest dream/ }).click();
    await tap(page, "Delete dream");
    await tap(page, "Tap again to delete for good");
    await card.getByText("You told 7 dreams and kept flying.").waitFor();
    assert.equal(await card.getByText("The Pig Pilot").count(), 0);
  });

  await step("this month is counted up to today, and has a recap only when asked", async () => {
    await page.getByRole("button", { name: "Later month" }).click();
    await card.getByRole("heading", { name: monthName(0) }).waitFor();
    const nights = now.getDate();
    await card.getByText(`Dreams on 1 of ${nights} ${nights === 1 ? "night" : "nights"}`).waitFor();
    await card.getByText("With 3 dreams, the AI can write a recap of this month.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Later month" }).isDisabled(), true);
    const body = { from: morning(1, 1), to: morning(0, 1) };
    assert.equal((await api(page, "POST", "recaps/2026-01", { ...body, to: body.from })).status, 400);
    assert.equal((await api(page, "POST", "recaps/2026-01", { from: 0, to: 86_400_000 })).status, 409, "no dreams back then");
  });

  await step("example dreams fill the patterns, and go again without touching your own", async () => {
    const own = async () => (await api(page, "GET", "patterns?since=0")).body.dreams.map(({ id }) => id);
    const before = await own();
    await tap(page, "Dreams");
    await tap(page, "Profile and settings");
    await tap(page, "Add example dreams");
    await page.getByText("Done. Have a look at Patterns.").waitFor();
    assert.equal((await own()).length, before.length + 48);
    await api(page, "PUT", "examples", { offset: 0 });
    assert.equal((await own()).length, before.length + 48, "a second tap doesn't add them twice");
    const { dreams } = (await api(page, "GET", "dreams")).body;
    const newest = dreams.find(({ example }) => example);
    assert.deepEqual([newest.title, newest.status, newest.retry], ["The Last Stop", "tagged", false]);
    assert.ok([6, 7, 8].includes(new Date(newest.recordedAt).getHours()), "told in the morning");
    await tap(page, "‹ Dreams");
    await page.getByText("· Example").first().waitFor();
    await tap(page, "Patterns");
    await card.waitFor();
    assert.ok((await page.locator("#patterns .insight").count()) >= 3);
    await shot(page, "examples");
    await page.locator("#patterns .insight").first().scrollIntoViewIfNeeded();
    await shot(page, "examples-insights");
    await row("Anna").scrollIntoViewIfNeeded();
    await shot(page, "examples-rows");
    await tap(page, "Dreams");
    await tap(page, "Profile and settings");
    await tap(page, "Remove the example dreams");
    await page.getByText("The example dreams are gone.").waitFor();
    assert.deepEqual(await own(), before);
    assert.ok(!(await api(page, "GET", "labels")).body.labels.some(({ name }) => name === "Station"));
  });

  await step("recaps are in the export, and gone after deleting everything", async () => {
    await tap(page, "Export everything");
    const download = page.waitForEvent("download");
    await tap(page, "Save the file");
    const path = join(data, "export.zip");
    await (await download).saveAs(path);
    const { recaps, dreams } = JSON.parse(execFileSync("unzip", ["-p", path, "dreams.json"]));
    assert.deepEqual([recaps.length, dreams.length], [2, (await listDreams(page)).length]);
    assert.match(execFileSync("unzip", ["-p", path, "dreams.txt"], { encoding: "utf8" }), /Recap of \d{4}-\d\d\n\nYou told 7 dreams/);
    await tap(page, "Delete everything");
    await tap(page, "Tap again: every dream is gone for good");
    await page.getByText("Everything is deleted.").waitFor();
    assert.equal(await page.locator("#patterns-content > *").count(), 0);
    await tap(page, "‹ Dreams");
    await tap(page, "Patterns");
    await page.getByText("Patterns appear here once you have saved some dreams.").waitFor();
    assert.deepEqual((await api(page, "GET", "patterns?since=0")).body, { firstAt: null, dreams: [], labels: [], recaps: [] });
  });
};

await withApp(8794, test, (data) => seedVersion1(data, dreams));
