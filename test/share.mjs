// The reminder, a dream as a card, and all dreams as a PDF.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, shot, tap, useOldLogin, withApp } from "./browser.mjs";
import { seedVersion1, step, until } from "./harness.mjs";

const DAY = 86_400_000;
const LONG = Array.from({ length: 400 }, (_, i) => `Corridor number ${i + 1} led to another corridor.`).join(" ");
const texts = [
  ["The Night Train", "The train left without shoes and the station kept melting.\n\nThen I woke up."],
  ["Endless Corridors", LONG],
  ["Größere Übung", "Ich flog über die Dächer, „ganz leise“, und Oma winkte. 🎈"],
  ["القطار", "كنت أطير فوق البحر مع صديقي ثم استيقظت."],
  ["海の夢", "海の上を飛んでいた。".repeat(30)],
  [null, ""],
];
const dreams = texts.map(([title, transcript], index) => ({
  id: crypto.randomUUID(), title, transcript, status: "transcribed", audioBytes: 10,
  recordedAt: Date.now() - (2 + index * 9) * DAY,
}));
const [TRAIN, CORRIDORS] = dreams;

const test = async ({ url, data, context, open }) => {
  const page = await open();
  const pushes = async () => (await fetch(`${url}/api/test-pushes`)).json();
  /** What Cloudflare does every five minutes. */
  const tick = async (time = Date.now()) => {
    const response = await fetch(`${url}/cdn-cgi/local/scheduled?time=${time}&cron=${encodeURIComponent("*/5 * * * *")}`);
    assert.equal(response.status, 200, await response.text());
    return (await pushes()).map(({ path }) => path);
  };
  const clockIn = (timeZone, time) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(time);
  const save = (path, time, timeZone = "UTC", host = "web.push.apple.com") =>
    api(page, "PUT", "reminder", { endpoint: `https://${host}/${path}`, time, timeZone });
  const remove = (path) => api(page, "DELETE", "reminder", { endpoint: `https://web.push.apple.com/${path}` });
  // Noon in Tokyo tomorrow, so that no test runs over midnight there.
  const noon = Math.floor(Date.now() / DAY) * DAY + DAY + 3 * 3_600_000;
  const minutes = (count) => noon + count * 60_000;

  await step("only real push services, times and time zones are accepted", async () => {
    await useOldLogin(page);
    for (const [title, id] of dreams.map(({ title, id }) => [title, id])) {
      if (title) assert.equal((await api(page, "PATCH", `dreams/${id}`, { title })).status, 200);
    }
    assert.equal((await save("a", "07:00", "UTC", "evil.example")).status, 400);
    assert.equal((await save("a", "07:00", "UTC", "web.push.apple.com.evil.example")).status, 400);
    assert.equal((await save("a", "7:00")).status, 400);
    assert.equal((await save("a", "24:00")).status, 400);
    assert.equal((await save("a", "07:00", "Mars/Olympus")).status, 400);
    assert.deepEqual(await tick(), []);
  });

  await step("a reminder comes once a day, at its time in its time zone, and without any content", async () => {
    assert.equal(clockIn("Asia/Tokyo", noon), "12:00");
    await save("tokyo", "12:00", "Asia/Tokyo");
    assert.deepEqual(await tick(minutes(-5)), []);
    await fetch(`${url}/cdn-cgi/local/scheduled?time=${noon}`);
    const [push, ...more] = await pushes();
    assert.deepEqual([push.path, push.bytes, more.length], ["/tokyo", 0, 0]);
    assert.equal(push.claims.aud, "https://web.push.apple.com");
    assert.equal(push.claims.sub, url);
    assert.ok(push.claims.exp - Date.now() / 1000 < 86_400, "Apple allows a day at most");
    assert.deepEqual([push.headers.ttl, push.headers.urgency], ["3600", "high"]);
    assert.deepEqual(await tick(minutes(5)), []);
    await save("tokyo", "12:00", "Asia/Tokyo"); // the app saves it again whenever Settings are opened
    assert.deepEqual(await tick(minutes(10)), []);
    assert.deepEqual(await tick(minutes(24 * 60)), ["/tokyo"]);
    assert.deepEqual(await tick(minutes(48 * 60 + 61)), [], "an hour late is too late");
    await remove("tokyo");
    assert.deepEqual(await tick(minutes(72 * 60)), []);
  });

  await step("a push service that is down gets another try, and a phone that is gone is forgotten", async () => {
    for (const path of ["busy", "gone", "refused"]) await save(path, "12:00", "Asia/Tokyo");
    assert.deepEqual(await tick(noon), []);
    assert.deepEqual(await tick(minutes(5)), ["/busy"]);
    const attempt = (path) => api(page, "POST", "reminder/try", { endpoint: `https://web.push.apple.com/${path}` });
    assert.equal((await attempt("gone")).status, 404);
    assert.match((await attempt("refused")).body.error, /refused: 403.*BadJwtToken/);
    for (const path of ["busy", "refused"]) await remove(path);
  });

  await step("no reminder after a dream that day", async () => {
    await save("told", "12:00", "Asia/Tokyo");
    const dream = `dreams/${crypto.randomUUID()}`;
    await api(page, "PUT", dream, { recordedAt: minutes(-300), durationMs: 1000, audioType: "audio/mp4", audioBytes: 3 });
    assert.deepEqual(await tick(noon), []);
    await api(page, "DELETE", dream);
    assert.deepEqual(await tick(minutes(24 * 60)), ["/told"]);
    await remove("told");
  });

  await step("the switch in Settings", async () => {
    await context.grantPermissions(["notifications"], { origin: url });
    // The test browser has no push service of its own.
    await page.evaluate(() => {
      let subscription = null;
      PushManager.prototype.getSubscription = async () => subscription;
      PushManager.prototype.subscribe = async ({ applicationServerKey }) =>
        (subscription = {
          endpoint: `https://web.push.apple.com/phone?${applicationServerKey.length}`,
          unsubscribe: async () => ((subscription = null), true),
        });
    });
    await tap(page, "Dreams");
    await tap(page, "Profile and settings");
    const toggle = page.getByRole("switch", { name: "Remind me" });
    await toggle.click();
    await page.getByText("It comes within five minutes of this time").waitFor();
    await page.fill("#reminder-time", "06:45");
    await until("it's saved", () => page.evaluate(() => JSON.parse(localStorage.getItem("reminder")).time === "06:45"));
    await tap(page, "Send one now");
    await page.getByText("Sent. It should be here in a moment.").waitFor();
    assert.deepEqual((await pushes()).map(({ path }) => path), ["/phone"]);
    await toggle.scrollIntoViewIfNeeded();
    await shot(page, "reminder");
    await toggle.click();
    await page.getByText("A notification at a time you choose").waitFor();
    assert.equal((await api(page, "POST", "reminder/try", { endpoint: "https://web.push.apple.com/phone?87" })).status, 404);
    assert.equal(await page.evaluate(() => localStorage.getItem("reminder")), null);
  });

  await step("a push without content becomes a notification", async () => {
    // This browser never allows notifications, so the test notes what would be shown.
    const [worker] = context.serviceWorkers();
    await worker.evaluate(() => {
      self.shown = [];
      self.registration.showNotification = async (title, { silent }) => self.shown.push([title, silent]);
    });
    const cdp = await context.newCDPSession(page);
    const registrations = [];
    cdp.on("ServiceWorker.workerRegistrationUpdated", (event) => registrations.push(...event.registrations));
    await cdp.send("ServiceWorker.enable");
    await until("the service worker is there", () => registrations.length > 0);
    await cdp.send("ServiceWorker.deliverPushMessage", { origin: url, registrationId: registrations[0].registrationId, data: "" });
    await until("it's shown", () => worker.evaluate(() => self.shown.length > 0));
    assert.deepEqual(await worker.evaluate(() => self.shown), [["What did you dream?", true]]);
  });

  const openDream = async (title) => {
    await page.locator(".dream .open", { hasText: title }).click();
    await page.getByRole("heading", { name: title }).waitFor();
    await tap(page, "Share");
    await page.locator("#share-card:enabled").waitFor();
  };
  const cardSize = () => page.$eval("#card-preview", (image) => [image.naturalWidth, image.naturalHeight]);

  await step("a dream becomes a card, with the parts you want", async () => {
    await page.click("#open-profile");
    await page.fill("#name", "Luna");
    await page.press("#name", "Enter");
    await page.getByText("Saved.").filter({ visible: true }).waitFor();
    await tap(page, "‹ Settings");
    await tap(page, "‹ Dreams");
    await page.getByText("The Night Train").waitFor();
    await openDream("The Night Train");
    assert.deepEqual(await cardSize(), [1080, 1080]);
    await shot(page, "card");
    const before = await page.getAttribute("#card-preview", "src");
    await tap(page, "Your name");
    await until("it's drawn again", async () => (await page.getAttribute("#card-preview", "src")) !== before);
    await page.locator("#share-card:enabled").waitFor();
    const download = page.waitForEvent("download");
    await page.click("#share-card");
    assert.match((await download).suggestedFilename(), /^\d{4}-\d\d-\d\d The Night Train\.jpg$/);
    await tap(page, "‹ Dream");
    await tap(page, "Draw this dream");
    await page.locator(".picture").waitFor();
    await tap(page, "Share");
    await page.locator("#share-card:enabled").waitFor();
    assert.deepEqual(await page.locator("#card-parts button").allInnerTexts(), ["Text", "Picture", "Your name"]);
    await shot(page, "card-picture");
    await tap(page, "‹ Dream");
    await tap(page, "‹ Dreams");
    await openDream("Endless Corridors");
    const [, height] = await cardSize();
    assert.ok(height > 1850 && height <= 1920, "a very long text is cut off");
    await shot(page, "card-long");
    await tap(page, "‹ Dream");
    await tap(page, "‹ Dreams");
    await openDream("القطار");
    await shot(page, "card-arabic");
    await tap(page, "‹ Dream");
    await tap(page, "‹ Dreams");
  });

  await step("all dreams become a PDF that can be searched", async () => {
    await tap(page, "Profile and settings");
    await tap(page, "Make a PDF");
    await page.getByText(/^6 dreams, \d/).waitFor();
    const download = page.waitForEvent("download");
    await tap(page, "Save the PDF");
    const path = process.env.SCREENSHOTS ? join(process.env.SCREENSHOTS, "dreams.pdf") : join(data, "dreams.pdf");
    await (await download).saveAs(path);
    const words = execFileSync("pdftotext", ["-layout", path, "-"], { encoding: "utf8" });
    const pages = words.split("\f");
    assert.match(pages[0], /Dreams of Luna/);
    assert.ok(words.indexOf("Größere Übung") < words.indexOf("Endless Corridors"), "the oldest comes first");
    assert.match(words, /„ganz leise“/);
    assert.match(words, /海の上を飛んでいた/);
    assert.match(words, /Then I woke up\./);
    for (let number = 1; number <= 400; number += 57) assert.match(words, new RegExp(`Corridor\\s+number\\s+${number}\\s+led`));
    if (process.env.SCREENSHOTS) writeFileSync(join(process.env.SCREENSHOTS, "dreams.txt"), words);
  });
};

await withApp(8798, test, (data) => seedVersion1(data, dreams));
