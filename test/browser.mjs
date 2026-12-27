// The app in a real browser, for the test scripts that need one.
// Uses the Playwright that is installed on the machine, so the project doesn't depend on it.
import { createRequire } from "node:module";
import { join } from "node:path";
import { CODE, EMAIL, makeDataDir, PASSWORD, withServer } from "./harness.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.env.SCREENSHOTS;
let passkeys = [];

/** Runs the test with a server and a browser that is like a phone. `open` opens the app in a new page. */
export async function withApp(port, test, prepare = () => {}) {
  const data = await makeDataDir();
  prepare(data);
  await withServer(port, data, async (url, addToLog) => {
    const browser = await chromium.launch({
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    context.setDefaultTimeout(8000);
    await test({ url, data, context, open: (other = context) => openPage(other, url, addToLog) });
    await browser.close();
  });
  process.exit(); // also ends a browser that is still open after a failure
}

/** From the first page to "login" or "join". */
export const goTo = (page, view) => page.locator(`#landing [data-go=${view}]`).first().click();

/** As whoever set up the app. */
export async function register(page) {
  await goTo(page, "login");
  await page.getByText("Forgot your password?").click();
  await page.getByText("I set up this app").click();
  await page.fill("#setup-code", CODE);
  await page.fill("#code-email", EMAIL);
  await page.fill("#code-password", PASSWORD);
  await tap(page, "Save and log in");
  await skipOffer(page);
}

/** As anybody else. */
export async function joinAs(page, email, password = PASSWORD) {
  await goTo(page, "join");
  await page.fill("#join-email", email);
  await page.fill("#join-password", password);
  await tap(page, "Create account");
  await skipOffer(page);
}

export async function skipOffer(page) {
  const ready = page.locator("#capture-title", { hasText: "Tap and talk" });
  const offer = page.getByRole("button", { name: "Not now" }); // Face ID, unless the account already has a passkey
  await ready.or(offer).filter({ visible: true }).waitFor();
  if (await offer.isVisible()) await offer.click();
  await ready.waitFor();
}

export async function logIn(page, email = EMAIL, password = PASSWORD) {
  if (await page.locator("#landing").isVisible()) await goTo(page, "login");
  await page.fill("#login-email", email);
  await page.fill("#login-password", password);
  await tap(page, "Log in");
}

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

export function tap(page, name) {
  return page.getByRole("button", { name, exact: true }).click();
}

export async function recordFor(page, ms, answers = []) {
  await page.click("#record");
  await page.locator("body.recording").waitFor();
  await page.waitForTimeout(ms);
  await page.click("#record");
  for (const name of answers) await tap(page, name);
  await tap(page, answers.length ? "Done" : "Skip");
}

export function api(page, method, path, body) {
  return page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/${path}`, { method, body: body && JSON.stringify(body) });
      const isJson = response.headers.get("content-type")?.includes("json");
      return { status: response.status, body: await (isJson ? response.json() : response.text()) };
    },
    [method, path, body],
  );
}

export async function listDreams(page) {
  return (await api(page, "GET", "dreams")).body.dreams;
}

/** What is in the phone's own storage right now. */
export function stored(page) {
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

export async function shot(page, name) {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
}
