// Runs the whole app in a real browser: npm test
// Uses the Playwright that is installed on the machine, so the project doesn't depend on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { CODE, makeDataDir, names, step, until, withServer } from "./harness.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.env.SCREENSHOTS;
const data = await makeDataDir();
let passkeys = [];

await withServer(8790, data, async (URL, addToLog) => {
  const browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  context.setDefaultTimeout(8000);
  let page = await openPage(context, URL, addToLog);
  const status = () => page.locator("#capture-status").textContent();
  const title = (text) => page.locator("#capture-title", { hasText: text }).waitFor();

  await step("the server refuses anyone who isn't logged in", async () => {
    const id = crypto.randomUUID();
    const headers = { origin: URL };
    for (const [method, path] of [
      ["GET", "session"], ["GET", "dreams"], ["GET", "labels"], ["PUT", `dreams/${id}`], ["PATCH", `dreams/${id}`],
      ["DELETE", `dreams/${id}`], ["PUT", `dreams/${id}/answers`], ["PUT", `dreams/${id}/parts/0`],
      ["GET", `dreams/${id}/parts/0`], ["POST", `dreams/${id}/complete`], ["POST", `dreams/${id}/process`],
    ]) {
      assert.equal((await fetch(`${URL}/api/${path}`, { method, headers })).status, 401, `${method} ${path}`);
    }
    for (const origin of ["https://evil.example", undefined]) {
      const response = await fetch(`${URL}/api/login/options`, { method: "POST", headers: origin ? { origin } : {} });
      assert.equal(response.status, 403);
    }
  });

  await step("a wrong setup code is refused", async () => {
    await page.getByText("First time here").click();
    await page.fill("#setup-code", "not-the-right-setup-code");
    await tap(page, "Create passkey");
    await page.getByText("That setup code isn’t right.").waitFor();
    await shot(page, "login");
  });

  await step("the setup code creates a passkey, once", async () => {
    await page.fill("#setup-code", CODE);
    await tap(page, "Create passkey");
    await title("Tap and talk");
    await shot(page, "capture");
    const again = await api(page, "POST", "register/options", { code: CODE });
    assert.equal(again.status, 403);
    assert.match(again.body.error, /has been used/);
  });

  await step("logging out and back in with the passkey", async () => {
    await tap(page, "Dreams");
    await page.getByText("No dreams yet.").waitFor();
    await tap(page, "Settings");
    await tap(page, "Log out");
    await page.locator("#login").waitFor();
    assert.equal((await api(page, "GET", "session")).status, 401);
    await page.click("#login-button");
    await title("Tap and talk");
    const cookie = (await context.cookies()).find(({ name }) => name === "__Host-session");
    assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict");
  });

  await step("a dream is saved while the questions are on the screen, and only then leaves the phone", async () => {
    await page.click("#record");
    await page.waitForTimeout(2500);
    assert.ok((await stored(page)).chunks >= 1, "audio is on the phone while recording");
    await shot(page, "recording");
    await page.click("#record");
    await page.getByText("Your dream is saved.").waitFor();
    assert.deepEqual(await stored(page), { recordings: 0, chunks: 0 });
  });

  await step("the answers are kept with every tap, and saved with the dream", async () => {
    for (const name of ["Friend", "Scared", "Falling", "Flying", "Falling"]) await tap(page, name);
    await shot(page, "prompts");
    assert.match(await page.evaluate(() => JSON.stringify(localStorage)), /Scared/);
    await tap(page, "Done");
    await title("Saved");
    const [dream] = await listDreams(page);
    assert.deepEqual(names(dream), ["Flying", "Friend", "Scared"]);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /answers/);
  });

  await step("a failed text, and then failed tags, can be retried", async () => {
    await tap(page, "Dreams");
    await page.getByText("Not transcribed yet").click();
    await page.getByText("No text yet: 3040").waitFor();
    await tap(page, "Try again");
    await page.getByText("No title and tags yet: The AI’s answer").waitFor();
    assert.ok(await page.getByText("I was flying over the sea").count(), "the text is there without the tags");
    await tap(page, "Try again");
    await page.getByRole("heading", { name: "Over the Sea" }).waitFor();
    await shot(page, "dream");
    const [dream] = await listDreams(page);
    assert.ok(dream.transcript.includes(`${dream.audioBytes} bytes`), "Whisper gets the complete recording");
    // The AI's guess "Happy" doesn't replace the feeling that was tapped, and odd answers are ignored.
    assert.deepEqual(names(dream), ["Anna", "Boat", "Flying", "Friend", "Scared", "The sea"]);
  });

  await step("the recording plays back", async () => {
    await tap(page, "Listen");
    await page.waitForFunction(() => document.querySelector("audio")?.currentTime > 0.3);
  });

  await step("no signal: dream and answers wait on the phone, even after a restart", async () => {
    await tap(page, "‹ Dreams");
    await page.click("nav [data-view=capture]");
    await context.setOffline(true);
    await recordFor(page, 1500, ["Anna", "Angry"]);
    await until("the app says so", async () => /back online/.test(await status()));
    await shot(page, "offline");
    await page.close();
    page = await openPage(context, URL, addToLog);
    await until("the app opens offline", async () => /back online/.test(await status()));
    assert.equal((await stored(page)).recordings, 1);
    await context.setOffline(false);
    await until("it uploads", async () => (await stored(page)).recordings === 0, 15_000);
    await until("the answers follow", async () => {
      const dreams = await listDreams(page);
      return dreams.length === 2 && names(dreams[0]).includes("Angry") && !names(dreams[0]).includes("Happy");
    });
  });

  await step("the server never confirms: the dream stays on the phone", async () => {
    await page.route("**/complete", (route) => route.fulfill({ status: 500, body: "{}" }));
    await recordFor(page, 1500);
    await until("the app says so", async () => /safe on this phone/.test(await status()));
    assert.equal((await stored(page)).recordings, 1);
    assert.equal((await listDreams(page)).length, 2, "a half-saved dream isn't listed");
    await page.unroute("**/complete");
    await tap(page, "Try again");
    await title("Saved");
    assert.equal((await stored(page)).recordings, 0);
  });

  await step("the app is closed while recording: what was said is kept", async () => {
    await page.click("#record");
    await page.waitForTimeout(3200);
    await page.close();
    page = await openPage(context, URL, addToLog);
    await until("it uploads", async () => (await listDreams(page)).length === 4);
    const [dream] = await listDreams(page);
    assert.ok(dream.durationMs >= 2000);
    assert.equal((await stored(page)).recordings, 0);
  });

  await step("the phone's storage fails: the dream is still saved", async () => {
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new Error("storage is broken");
      };
    });
    await recordFor(page, 1500);
    await title("Saved");
    assert.equal((await listDreams(page)).length, 5);
    await page.reload();
    await title("Tap and talk");
  });

  await step("the login has run out: recording still works, and uploads after logging in", async () => {
    await context.clearCookies();
    await recordFor(page, 1500);
    await until("the app asks", async () => /Log in to upload/.test(await status()));
    assert.equal((await stored(page)).recordings, 1);
    await page.click("#capture-action");
    await until("it uploads", async () => (await stored(page)).recordings === 0);
    assert.equal((await listDreams(page)).length, 6);
  });

  await step("a long recording is split, checked and put back together", async () => {
    const result = await page.evaluate(async () => {
      const id = crypto.randomUUID();
      const bytes = 2_000_000;
      const put = (path, body) => fetch(`/api/dreams/${id}${path}`, { method: "PUT", body });
      const complete = () => fetch(`/api/dreams/${id}/complete`, { method: "POST" });
      const base64 = (length) => btoa("x".repeat(length));
      await put("", JSON.stringify({ recordedAt: 1000, durationMs: 9000, audioType: "audio/mp4", audioBytes: bytes }));
      await put("/parts/0", base64(900_000));
      await put("/parts/1", base64(900_000));
      const incomplete = (await complete()).status;
      const extra = (await put("/parts/3", base64(3))).status;
      const tooBig = (await put("/parts/2", base64(900_003))).status;
      await put("/parts/2", base64(200_000));
      const done = (await complete()).status;
      const overwrite = (await put("/parts/0", base64(3))).status;
      const dream = await (await fetch(`/api/dreams/${id}/process`, { method: "POST" })).json();
      return { incomplete, extra, tooBig, done, overwrite, dream };
    });
    const { dream, ...statuses } = result;
    assert.deepEqual(statuses, { incomplete: 409, extra: 400, tooBig: 400, done: 200, overwrite: 409 });
    await until("it is transcribed", async () => {
      const { dreams } = (await api(page, "GET", "dreams")).body;
      return dreams.find(({ id }) => id === dream.id)?.transcript?.includes("2000000 bytes");
    });
  });

  await step("everything about a dream can be edited, and the AI leaves it alone afterwards", async () => {
    await page.click("nav [data-view=journal]");
    await page.locator(".open").first().click();
    await tap(page, "Edit");
    await page.getByLabel("Title").fill("Über den Wolken");
    await page.getByLabel("Dream", { exact: true }).fill("Ich flog mit Zoë.\n100% wahr.");
    await page.getByRole("button", { name: "Remove Boat" }).click();
    await tap(page, "Calm");
    await page.getByLabel("Add a person").fill("  zoë ");
    await page.getByLabel("Add a person").press("Enter");
    await page.getByLabel("Add a tag").fill("clouds"); // typed, but not added before saving
    await shot(page, "edit");
    await tap(page, "Save");
    await page.getByRole("heading", { name: "Über den Wolken" }).waitFor();
    const [{ id }] = await listDreams(page);
    const { body: dream } = await api(page, "POST", `dreams/${id}/process`);
    assert.equal(dream.title, "Über den Wolken");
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

  await step("deleting takes two taps, and removes the recording as well", async () => {
    const before = await listDreams(page);
    await page.locator(".headline", { hasText: "Über den Wolken" }).click();
    await tap(page, "Delete");
    assert.equal((await listDreams(page)).length, before.length);
    await tap(page, "Tap again to delete for good");
    await until("it's gone", async () => (await page.locator(".dream").count()) === before.length - 1);
    const response = await page.evaluate((id) => fetch(`/api/dreams/${id}/parts/0`).then((r) => r.status), before[0].id);
    assert.equal(response, 404);
    const { labels } = (await api(page, "GET", "labels")).body;
    assert.ok(!labels.some(({ name }) => name === "Zoë"), "nobody else has met Zoë");
    assert.ok(labels.some(({ name }) => name === "Anna"));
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
    assert.deepEqual(files.sort(), ["dreams.json", "dreams.txt", ...dreams.map(({ recording }) => recording)].sort());
    assert.match(execFileSync("unzip", ["-p", path, "dreams.txt"], { encoding: "utf8" }), /Over the Sea[^]*People: Anna/);
  });

  await browser.close();
}).finally(() => process.exit()); // also ends a browser that is still open after a failure

async function openPage(context, url, addToLog) {
  const page = await context.newPage();
  page.on("pageerror", (error) => addToLog(`\n[page] ${error}`));
  page.on("console", (message) => addToLog(`\n[console] ${message.text()}`));
  // A virtual Face ID. Its passkeys are copied to every new page, like iCloud Keychain would.
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  for (const credential of passkeys) await cdp.send("WebAuthn.addCredential", { authenticatorId, credential });
  cdp.on("WebAuthn.credentialAdded", ({ credential }) => (passkeys = [credential]));
  cdp.on("WebAuthn.credentialAsserted", ({ credential }) => (passkeys = [credential]));
  await page.goto(url);
  return page;
}

function tap(page, name) {
  return page.getByRole("button", { name, exact: true }).click();
}

async function recordFor(page, ms, answers = []) {
  await page.click("#record");
  await page.locator("body.recording").waitFor();
  await page.waitForTimeout(ms);
  await page.click("#record");
  for (const name of answers) await tap(page, name);
  await tap(page, answers.length ? "Done" : "Skip");
}

function api(page, method, path, body) {
  return page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/${path}`, { method, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    },
    [method, path, body],
  );
}

async function listDreams(page) {
  return (await api(page, "GET", "dreams")).body.dreams;
}

/** What is in the phone's own storage right now. */
function stored(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("before-it-fades");
      request.onsuccess = () => resolve(request.result);
    });
    const count = (name) =>
      new Promise((resolve) => {
        const request = db.transaction(name).objectStore(name).count();
        request.onsuccess = () => resolve(request.result);
      });
    const result = { recordings: await count("recordings"), chunks: await count("chunks") };
    db.close();
    return result;
  });
}

async function shot(page, name) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}
