// Registering, the password, Face ID, and the profile.
import assert from "node:assert/strict";
import { api, goTo, logIn, shot, tap, withApp } from "./browser.mjs";
import { CODE, EMAIL, PASSWORD, step, until } from "./harness.mjs";

const NEW_PASSWORD = "a boat made of toast";

await withApp(8796, async ({ url, context, open }) => {
  const page = await open();
  const recording = () => page.locator("#capture-title", { hasText: "Tap and talk" }).waitFor();
  const says = (text) => page.getByText(text).filter({ visible: true }).first().waitFor();
  const openProfile = async () => {
    await tap(page, "Dreams");
    await tap(page, "Profile and settings");
    await page.click("#open-profile");
    await page.locator("#profile").waitFor();
  };
  const logOut = async () => {
    await tap(page, "‹ Settings");
    await tap(page, "Log out");
    await page.locator("#landing").waitFor();
    await goTo(page, "login");
  };
  const sent = [];
  page.on("request", (request) => sent.push(request.postData() ?? ""));
  /** Straight to the server, from a made-up place. */
  const tryKey = (key, email = EMAIL, address = "192.0.2.1") =>
    fetch(`${url}/api/login`, {
      method: "POST",
      headers: { origin: url, "cf-connecting-ip": address },
      body: JSON.stringify({ email, key }),
    });

  await step("a wrong setup code and a short password are refused", async () => {
    await shot(page, "landing");
    await goTo(page, "login");
    await shot(page, "login");
    assert.equal((await tryKey("k".repeat(43), EMAIL, "192.0.2.3")).status, 403, "there is no password to log in with yet");
    await page.getByText("Forgot your password?").click();
    await page.getByText("I set up this app").click();
    await page.fill("#setup-code", "not-the-right-setup-code");
    await page.fill("#code-email", EMAIL);
    await page.fill("#code-password", "short");
    await tap(page, "Save and log in");
    assert.equal(await page.$eval("#code-password", (input) => input.validity.tooShort), true);
    await page.fill("#code-password", PASSWORD);
    await tap(page, "Save and log in");
    await says("That setup code isn’t right.");
    await shot(page, "register");
  });

  await step("the setup code creates the login, once", async () => {
    await page.fill("#setup-code", CODE);
    await tap(page, "Save and log in");
    await says("Log in with Face ID next time?");
    await shot(page, "face-id-offer");
    await tap(page, "Not now");
    await recording();
    const again = await api(page, "POST", "register", { code: CODE, email: EMAIL, key: "k".repeat(43) });
    assert.equal(again.status, 403);
    assert.match(again.body.error, /has been used/);
  });

  await step("a wrong password and an unknown email get the same answer", async () => {
    await openProfile();
    await logOut();
    for (const [email, password] of [[EMAIL, "the wrong password"], ["other@example.com", PASSWORD]]) {
      await logIn(page, email, password);
      await says("The email or the password isn’t right.");
      await page.evaluate(() => (document.getElementById("login-status").textContent = ""));
    }
    await logIn(page, "Dreamer@Example.com");
    await says("Log in with Face ID next time?");
    assert.ok(sent.some((body) => body.includes(EMAIL)));
    assert.ok(!sent.some((body) => body.includes(PASSWORD)), "the password itself is never sent");
  });

  await step("Face ID is turned on with one tap, and logs in", async () => {
    await tap(page, "Use Face ID");
    await recording();
    await openProfile();
    await until("it's in the profile", async () => (await page.locator("#passkeys li").count()) === 1);
    await logOut();
    await tap(page, "Log in with Face ID");
    await recording();
  });

  await step("guessing stops after ten tries, even all at once, and only for whoever guesses", async () => {
    const tries = await Promise.all(Array.from({ length: 25 }, () => tryKey("x".repeat(43))));
    const count = (status) => tries.filter((response) => response.status === status).length;
    assert.deepEqual([count(403), count(429)], [10, 15]);
    assert.equal((await tryKey("x".repeat(43), EMAIL, "192.0.2.2")).status, 403);
    await openProfile();
    await logOut();
    await logIn(page);
    await recording(); // no offer, because there is a passkey
  });

  await step("a name and an animal are saved, and shown at once the next time", async () => {
    await openProfile();
    await page.fill("#name", "  Luna   Moon ");
    await page.press("#name", "Enter");
    await says("Saved.");
    assert.equal(await page.inputValue("#name"), "Luna Moon");
    await tap(page, "Penguin");
    await until("it's chosen", () => page.$eval("[aria-label=Penguin]", (node) => node.ariaPressed === "true"));
    await shot(page, "profile");
    await page.route("**/api/profile", (route) => route.abort());
    await page.reload();
    await recording();
    await tap(page, "Dreams");
    assert.match(await page.getAttribute("#open-settings img", "src"), /penguin/);
    await tap(page, "Profile and settings");
    assert.equal(await page.textContent("#profile-name"), "Luna Moon");
    await shot(page, "settings-profile");
    await page.unroute("**/api/profile");
  });

  await step("your own photo becomes a small square", async () => {
    await page.click("#open-profile");
    const wide = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [3000, 1500];
      const context = canvas.getContext("2d");
      const colours = context.createLinearGradient(0, 0, 3000, 1500);
      for (const [stop, colour] of ["#123", "#e95", "#5bd", "#fff"].entries()) colours.addColorStop(stop / 3, colour);
      context.fillStyle = colours;
      context.fillRect(0, 0, 3000, 1500);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const choose = (name, buffer) => page.setInputFiles("#photo", { name, mimeType: "image/png", buffer });
    await choose("photo.png", Buffer.from(wide, "base64"));
    await until("it's saved", async () => (await api(page, "GET", "profile")).body.picture.startsWith("/9j/"));
    await until("it's shown", () => page.$eval("#profile .avatar", (image) => image.src.startsWith("blob:") && image.naturalWidth === 384 && image.naturalHeight === 384));
    assert.equal(await page.locator(".animal[aria-pressed=true]").count(), 0);
    await shot(page, "profile-photo");
    await choose("broken.png", Buffer.from("this is no picture"));
    await says("This picture can’t be opened.");
    for (const picture of ["dragon", "/9j/<script>", `/9j/${"A".repeat(200_000)}`, 7]) {
      assert.equal((await api(page, "PATCH", "profile", { picture })).status, 400);
    }
  });

  await step("with a password login, changes need the current password", async () => {
    const change = (body) => api(page, "PUT", "profile/login", body);
    assert.equal((await change({ email: EMAIL, key: "k".repeat(43) })).status, 403);
    assert.equal((await api(page, "POST", "passkeys/options", {})).status, 403);
    await tap(page, "Change email or password");
    await page.fill("#change-email", "moon@example.com");
    await page.fill("#change-current", "the wrong password");
    await page.locator("#change-login [type=submit]").click();
    await says("Your current password isn’t right.");
    await shot(page, "change-login");
    await page.fill("#change-current", PASSWORD);
    await page.locator("#change-login [type=submit]").click();
    await says("Your other devices have to log in again.");
    assert.equal(await page.textContent("#current-email"), "moon@example.com");
    await logOut();
    await logIn(page, "moon@example.com"); // the password stayed the same
    await recording();
  });

  await step("a forgotten password is replaced after logging in with Face ID, and other devices are logged out", async () => {
    const [other] = await context.cookies();
    await openProfile();
    await context.clearCookies();
    await page.reload();
    await tap(page, "Dreams");
    await until("it asks for the login", () => page.locator("#login").isVisible());
    await tap(page, "Log in with Face ID");
    await recording();
    const session = () => fetch(`${url}/api/session`, { headers: { cookie: `${other.name}=${other.value}` } });
    assert.equal((await session()).status, 200);
    await openProfile();
    await until("no current password is needed", async () => (await api(page, "GET", "profile")).body.needsPassword === false);
    await tap(page, "Change email or password");
    assert.equal(await page.locator("#change-current").isVisible(), false);
    await page.fill("#change-password", NEW_PASSWORD);
    await page.locator("#change-login [type=submit]").click();
    await says("Your other devices have to log in again.");
    assert.equal((await session()).status, 401);
    assert.equal((await api(page, "GET", "session")).status, 200);
  });

  await step("Face ID can be removed, and added again with the password", async () => {
    await tap(page, "Remove");
    await tap(page, "Tap again to remove");
    await until("it's gone", async () => (await page.locator("#passkeys li").count()) === 0);
    await logOut();
    await tap(page, "Log in with Face ID");
    await says("This app doesn’t know that passkey.");
    await logIn(page, "moon@example.com", NEW_PASSWORD);
    await tap(page, "Not now");
    await openProfile();
    await tap(page, "Add Face ID");
    await page.fill("#face-id-password", NEW_PASSWORD);
    await tap(page, "Continue");
    await tap(page, "Turn on Face ID");
    await until("it's there", async () => (await page.locator("#passkeys li").count()) === 1);
    await page.locator("#add-face-id").scrollIntoViewIfNeeded();
    await shot(page, "profile-login");
    assert.equal(await page.textContent("#add-face-id"), "Add Face ID");
  });

  await step("logging out leaves nothing about you on the phone", async () => {
    await logOut();
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), []);
  });
});
