// Pictures of dreams, and finding the dreams that are like the one that is open.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { api, listDreams, shot, tap, useOldLogin, withApp } from "./browser.mjs";
import { call, seedVersion1, step, until } from "./harness.mjs";

const HOUR = 3_600_000;
const TOLD = [
  ["The Late Train", "The train left without shoes, and the station kept melting."],
  ["Melting Station", "Another train, another melting station, still without shoes."],
  ["Grandmother’s Soup", "Grandmother cooked soup inside a piano."],
  ["The Maths Exam", "An exam about numbers nobody ever invented."],
  ["Attic Sea", "Water filled the attic until fish came through the window."],
  ["Paper Birds", "Birds folded from newspaper argued about weather."],
  ["Moon Dentist", "A dentist on the moon counted craters."],
  ["The Quiet Tiger", "Some tiger slept under my desk during lunch."],
  ["Unpaintable", "Something unpaintable happened."],
];
// More than one round of texts to compare: each request reads at most 20.
const FILLER = Array.from({ length: 16 }, (_, index) => [`Filler ${index}`, `Filler${"abcdefghijklmnop"[index].repeat(5)} walked elsewhere.`]);
const dreams = [...TOLD, ...FILLER].map(([title, transcript], index) => ({
  id: crypto.randomUUID(), recordedAt: Date.now() - (index + 1) * HOUR, status: "tagged", title, transcript, audioBytes: 10,
}));
const [TRAIN, MELTING] = dreams;
const NO_TEXT = { id: crypto.randomUUID(), recordedAt: Date.now() - 90 * HOUR, status: "failed", transcript: null, error: "3040: Capacity", audioBytes: 10 };

const test = async ({ url, data, open }) => {
  const page = await open();
  const similar = page.locator("#dream .similar .headline");
  const picture = page.locator("#dream .picture");
  const isDrawn = () => picture.evaluate((image) => image.complete && image.naturalWidth === 2);
  const openDream = async (title) => {
    await page.locator(".dream .open", { hasText: title }).click();
    await page.getByRole("heading", { name: title }).waitFor();
  };

  await step("some dreams to compare", async () => {
    await Promise.all(dreams.map(({ id, title }) => call(url, "PATCH", `dreams/${id}`, { title })));
    await useOldLogin(page);
    await tap(page, "Dreams");
  });

  await step("a dream shows the ones that are like it, and nothing else", async () => {
    let rounds = 0;
    page.on("request", (request) => (rounds += request.url().endsWith("/similar") ? 1 : 0));
    await openDream("The Late Train");
    await similar.first().waitFor();
    assert.equal(await similar.first().innerText(), "Melting Station");
    assert.equal(rounds, 2, "25 texts take two rounds");
    const { body } = await api(page, "GET", `dreams/${TRAIN.id}/similar`);
    assert.ok(body.dreams.length <= 3 && !body.dreams.some(({ id }) => id === TRAIN.id), "never the dream itself");
    await similar.first().scrollIntoViewIfNeeded();
    await shot(page, "similar");
    assert.deepEqual((await api(page, "GET", `dreams/${NO_TEXT.id}/similar`)).body, { dreams: [], more: false });
  });

  await step("from dream to dream, and back again", async () => {
    await similar.first().click();
    await page.getByRole("heading", { name: "Melting Station" }).waitFor();
    await until("it works both ways", async () => (await similar.first().innerText().catch(() => "")) === "The Late Train");
    await tap(page, "‹ Back");
    await page.getByRole("heading", { name: "The Late Train" }).waitFor();
    await tap(page, "‹ Dreams");
  });

  await step("a changed text is compared anew", async () => {
    await api(page, "PATCH", `dreams/${MELTING.id}`, { transcript: "Grandmother cooked soup inside a piano, once more." });
    const { body } = await api(page, "GET", `dreams/${MELTING.id}/similar`);
    assert.equal(body.dreams[0].title, "Grandmother’s Soup");
  });

  await step("a picture is drawn when asked for, and stays", async () => {
    await openDream("The Late Train");
    assert.equal(await picture.count(), 0);
    await tap(page, "Draw this dream");
    await until("it's there", isDrawn);
    await page.evaluate(() => scrollTo(0, 0));
    await shot(page, "picture");
    await page.getByRole("button", { name: "Draw it again" }).waitFor();
    await page.reload();
    await tap(page, "Dreams");
    await openDream("The Late Train");
    await until("it's still there", isDrawn);
    const { body } = await api(page, "GET", "settings");
    assert.deepEqual([body.pictures, body.pictureBytes], [1, (await listDreams(page))[0].pictureBytes]);
  });

  await step("editing goes on while a picture is being drawn", async () => {
    let finish;
    await page.route("**/picture", async (route) => {
      if (route.request().method() === "POST") await new Promise((resolve) => (finish = resolve));
      await route.continue();
    });
    await tap(page, "Draw it again");
    await page.getByRole("button", { name: "Drawing…" }).waitFor();
    await tap(page, "Edit");
    await page.getByLabel("Title").fill("Typed in the meantime");
    await until("the server is asked", () => finish);
    finish();
    await page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/picture"));
    await page.waitForTimeout(300);
    assert.equal(await page.getByLabel("Title").inputValue(), "Typed in the meantime");
    await tap(page, "Save");
    await page.getByRole("heading", { name: "Typed in the meantime" }).waitFor();
    await page.getByRole("button", { name: "Draw it again" }).waitFor();
    await page.unroute("**/picture");
  });

  await step("a dream that can't be drawn says so", async () => {
    await tap(page, "‹ Dreams");
    await openDream("Unpaintable");
    await tap(page, "Draw this dream");
    await page.getByText("The AI couldn’t draw this dream. Please try again later.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Draw this dream" }).isEnabled(), true);
    assert.equal((await api(page, "POST", `dreams/${NO_TEXT.id}/picture`)).status, 409);
    await tap(page, "‹ Dreams");
  });

  await step("pictures are in the export", async () => {
    await tap(page, "Profile and settings");
    await page.getByText(/^25 recordings and 1 picture: |^26 recordings and 1 picture: /).waitFor();
    await tap(page, "Export everything");
    const download = page.waitForEvent("download");
    await tap(page, "Save the file");
    const path = join(data, "export.zip");
    await (await download).saveAs(path);
    execFileSync("unzip", ["-tq", path]);
    const entry = JSON.parse(execFileSync("unzip", ["-p", path, "dreams.json"])).dreams[0];
    assert.match(entry.picture, /^pictures\/.*Typed in the meantime.*\.png$/);
    assert.ok(execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).includes(entry.picture));
    await tap(page, "‹ Dreams");
  });

  await step("a picture can be deleted alone, and goes with its dream", async () => {
    await openDream("Typed in the meantime");
    await tap(page, "Delete picture");
    await tap(page, "Tap again to delete the picture");
    await page.getByRole("button", { name: "Draw this dream" }).waitFor();
    assert.equal(await picture.count(), 0);
    assert.equal((await fetch(`${url}/api/dreams/${TRAIN.id}/picture`)).status, 401, "nobody else can see pictures");
    assert.equal((await api(page, "GET", `dreams/${TRAIN.id}/picture`)).status, 404);
    assert.ok((await api(page, "POST", `dreams/${TRAIN.id}/picture`)).body.pictureBytes > 0);
    assert.equal((await api(page, "GET", `dreams/${TRAIN.id}/picture`)).status, 200);
    await api(page, "DELETE", `dreams/${TRAIN.id}`);
    assert.equal((await api(page, "GET", `dreams/${TRAIN.id}/picture`)).status, 404);
    const { body } = await api(page, "GET", `dreams/${MELTING.id}/similar`);
    assert.ok(!body.dreams.some(({ id }) => id === TRAIN.id), "a deleted dream isn't similar to anything");
  });
};

await withApp(8795, test, (data) => seedVersion1(data, [...dreams, NO_TEXT]));
