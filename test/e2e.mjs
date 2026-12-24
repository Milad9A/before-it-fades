// Runs the whole app in a real browser: npm test
// Uses the Playwright that is installed on the machine, so the project doesn't depend on it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const PORT = 8790;
const URL = `http://localhost:${PORT}`;
const CODE = "a-long-test-setup-code";
const shots = process.env.SCREENSHOTS;

const data = await mkdtemp(join(tmpdir(), "before-it-fades-"));
const server = spawn(
  "npx",
  ["wrangler", "dev", "-c", "test/wrangler.jsonc", "--port", `${PORT}`, "--persist-to", data, "--var", `SETUP_CODE:${CODE}`],
  { detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (log += chunk));

let browser;
let passkeys = [];
try {
  await until("the server starts", async () => (await fetch(URL).catch(() => null))?.ok, 40_000);
  browser = await chromium.launch({
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  context.setDefaultTimeout(8000);
  let page = await openPage(context);
  const status = () => page.locator("#capture-status").textContent();
  const title = (text) => page.locator("#capture-title", { hasText: text }).waitFor();

  await step("the server refuses anyone who isn't logged in", async () => {
    const id = crypto.randomUUID();
    const headers = { origin: URL };
    for (const [method, path] of [
      ["GET", "session"], ["GET", "dreams"], ["PUT", `dreams/${id}`], ["PUT", `dreams/${id}/parts/0`],
      ["GET", `dreams/${id}/parts/0`], ["POST", `dreams/${id}/complete`], ["POST", `dreams/${id}/transcribe`],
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
    await tap(page, "Log out");
    await page.locator("#login").waitFor();
    assert.equal((await api(page, "GET", "session")).status, 401);
    await page.click("#login-button");
    await title("Tap and talk");
    const cookie = (await context.cookies()).find(({ name }) => name === "__Host-session");
    assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict");
  });

  await step("a dream is saved, and only then leaves the phone", async () => {
    await page.click("#record");
    await page.waitForTimeout(2500);
    assert.ok((await stored(page)).chunks >= 1, "audio is on the phone while recording");
    await shot(page, "recording");
    await page.click("#record");
    await title("Saved");
    assert.deepEqual(await stored(page), { recordings: 0, chunks: 0 });
    await shot(page, "saved");
  });

  await step("a failed transcription can be retried", async () => {
    await tap(page, "Dreams");
    await page.getByText("Not transcribed yet.").waitFor();
    await tap(page, "Try again");
    await page.getByText("I was flying over the sea.").waitFor();
    const [dream] = (await api(page, "GET", "dreams")).body.dreams;
    assert.ok(dream.transcript.includes(`${dream.audioBytes} bytes`), "Whisper gets the complete recording");
  });

  await step("the recording plays back", async () => {
    await tap(page, "Listen");
    await page.waitForFunction(() => document.querySelector("audio")?.currentTime > 0.3);
    await shot(page, "journal");
  });

  await step("no signal: the dream waits on the phone, even after a restart", async () => {
    await page.click("nav [data-view=capture]");
    await context.setOffline(true);
    await recordFor(page, 1500);
    await until("the app says so", async () => /back online/.test(await status()));
    await shot(page, "offline");
    await page.close();
    page = await openPage(context);
    await until("the app opens offline", async () => /back online/.test(await status()));
    assert.equal((await stored(page)).recordings, 1);
    await context.setOffline(false);
    await until("it uploads", async () => (await stored(page)).recordings === 0, 15_000);
    assert.equal((await api(page, "GET", "dreams")).body.dreams.length, 2);
  });

  await step("the server never confirms: the dream stays on the phone", async () => {
    await page.route("**/complete", (route) => route.fulfill({ status: 500, body: "{}" }));
    await recordFor(page, 1500);
    await until("the app says so", async () => /safe on this phone/.test(await status()));
    assert.equal((await stored(page)).recordings, 1);
    assert.equal((await api(page, "GET", "dreams")).body.dreams.length, 2, "a half-saved dream isn't listed");
    await page.unroute("**/complete");
    await tap(page, "Try again");
    await title("Saved");
    assert.equal((await stored(page)).recordings, 0);
  });

  await step("the app is closed while recording: what was said is kept", async () => {
    await page.click("#record");
    await page.waitForTimeout(3200);
    await page.close();
    page = await openPage(context);
    await until("it uploads", async () => (await api(page, "GET", "dreams")).body.dreams.length === 4);
    const [dream] = (await api(page, "GET", "dreams")).body.dreams;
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
    assert.equal((await api(page, "GET", "dreams")).body.dreams.length, 5);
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
    assert.equal((await api(page, "GET", "dreams")).body.dreams.length, 6);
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
      const dream = await (await fetch(`/api/dreams/${id}/transcribe`, { method: "POST" })).json();
      return { incomplete, extra, tooBig, done, overwrite, dream };
    });
    const { dream, ...statuses } = result;
    assert.deepEqual(statuses, { incomplete: 409, extra: 400, tooBig: 400, done: 200, overwrite: 409 });
    await until("it is transcribed", async () => {
      const { dreams } = (await api(page, "GET", "dreams")).body;
      return dreams.find(({ id }) => id === dream.id)?.transcript?.includes("2000000 bytes");
    });
  });

  console.log("\nAll good.");
} catch (error) {
  console.error(error, "\n--- server log ---\n", log.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  process.kill(-server.pid);
  await rm(data, { recursive: true, force: true });
}

async function step(name, work) {
  const start = Date.now();
  await work();
  console.log(`✓ ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
}

async function until(what, check, timeout = 10_000) {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting until ${what}`);
}

async function openPage(context) {
  const page = await context.newPage();
  page.on("pageerror", (error) => (log += `\n[page] ${error}`));
  page.on("console", (message) => (log += `\n[console] ${message.text()}`));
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
  await page.goto(URL);
  return page;
}

function tap(page, name) {
  return page.getByRole("button", { name, exact: true }).click();
}

async function recordFor(page, ms) {
  await page.click("#record");
  await page.locator("body.recording").waitFor();
  await page.waitForTimeout(ms);
  await page.click("#record");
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
