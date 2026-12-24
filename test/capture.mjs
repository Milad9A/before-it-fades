// Logging in, recording, the quick questions, and everything that can go wrong before a dream is saved.
import assert from "node:assert/strict";
import { api, listDreams, recordFor, shot, stored, tap, withApp } from "./browser.mjs";
import { CODE, names, step, until } from "./harness.mjs";

await withApp(8790, async ({ url, context, open }) => {
  let page = await open();
  const status = () => page.locator("#capture-status").textContent();
  const title = (text) => page.locator("#capture-title", { hasText: text }).waitFor();

  await step("the server refuses anyone who isn't logged in", async () => {
    const id = crypto.randomUUID();
    const headers = { origin: url };
    for (const [method, path] of [
      ["GET", "session"], ["GET", "dreams"], ["GET", "labels"], ["PUT", `dreams/${id}`], ["PATCH", `dreams/${id}`],
      ["DELETE", `dreams/${id}`], ["PUT", `dreams/${id}/answers`], ["PUT", `dreams/${id}/star`],
      ["DELETE", `dreams/${id}/recording`], ["DELETE", "dreams"], ["GET", "settings"], ["PUT", "settings"],
      ["GET", "passkeys"], ["DELETE", "passkeys/abc"],
      ["PUT", `dreams/${id}/parts/0`],
      ["GET", `dreams/${id}/parts/0`], ["POST", `dreams/${id}/complete`], ["POST", `dreams/${id}/process`],
    ]) {
      assert.equal((await fetch(`${url}/api/${path}`, { method, headers })).status, 401, `${method} ${path}`);
    }
    for (const origin of ["https://evil.example", undefined]) {
      const response = await fetch(`${url}/api/login/options`, { method: "POST", headers: origin ? { origin } : {} });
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
    for (const name of ["Friend", "Scared", "Falling", "Flying", "Falling", "I knew I was dreaming"]) await tap(page, name);
    await shot(page, "prompts");
    assert.match(await page.evaluate(() => JSON.stringify(localStorage)), /Scared/);
    await tap(page, "Done");
    await title("Saved");
    const [dream] = await listDreams(page);
    assert.deepEqual(names(dream), ["Flying", "Friend", "Scared"]);
    assert.equal(dream.lucid, true);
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

  await step("the recording plays back, also when the page is redrawn", async () => {
    await tap(page, "Listen");
    await page.waitForFunction(() => document.querySelector("audio")?.currentTime > 0.3);
    await tap(page, "☆ Star");
    await page.getByRole("button", { name: "★ Starred" }).waitFor();
    await page.waitForFunction(() => document.querySelector("audio")?.currentTime > 1.5);
  });

  await step("no signal: dream and answers wait on the phone, even after a restart", async () => {
    await tap(page, "‹ Dreams");
    await page.click("nav [data-view=capture]");
    await context.setOffline(true);
    await recordFor(page, 1500, ["Anna", "Angry"]);
    await until("the app says so", async () => /back online/.test(await status()));
    await shot(page, "offline");
    await page.close();
    page = await open();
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
    page = await open();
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
});
