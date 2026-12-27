// Creating an account, logging in, and offering Face ID right after that.

import { currentAccount, isKnown, setAccount } from "./account";
import { forgetLabels } from "./answers";
import * as api from "./api";
import { syncAndReport } from "./capture";
import { $, tell } from "./dom";
import { clearJournal } from "./journal";
import { deriveKey } from "./password";
import { clearPatterns } from "./patterns";
import { forgetProfile, refreshProfile } from "./profile";
import { turnOffReminder } from "./reminder";
import { currentView, onShow, show } from "./views";

const joinForm = $<HTMLFormElement>("join-form");
const loginForm = $<HTMLFormElement>("login-form");
const codeForm = $<HTMLFormElement>("code-form");
const forgotten = $<HTMLDetailsElement>("forgotten");
const faceIdButton = $<HTMLButtonElement>("login-face-id");
const value = (id: string) => $<HTMLInputElement>(id).value;
const submitOf = (form: HTMLFormElement) => form.querySelector<HTMLButtonElement>("[type=submit]")!;

onShow("login", () => {
  loginForm.reset();
  codeForm.reset();
  forgotten.open = false;
  $("login-status").textContent = "";
  $("leave-login").hidden = isKnown(); // then there are the tabs
});

type LoggedIn = Promise<{ account: number }>;

/** Logs in, then carries on with whatever was waiting for it. `key` is what the password became, if there was one. */
async function enter(button: HTMLButtonElement, status: HTMLElement, logIn: () => LoggedIn, key?: () => string): Promise<void> {
  const from = currentView();
  button.disabled = true;
  status.textContent = "";
  try {
    const { account } = await logIn();
    if (currentAccount() !== account) await forgetPerson();
    setAccount(account);
    void refreshProfile();
    void syncAndReport();
    const offered = key !== undefined && (await offerFaceId(key()).catch(() => false));
    if (!offered && currentView() === from) show("capture");
    joinForm.reset();
  } catch (error) {
    tell(status, api.describeError(error));
  } finally {
    button.disabled = false;
  }
}

/** Somebody else used this phone before. Their recordings that aren't uploaded yet stay here, but wait for them. */
async function forgetPerson(): Promise<void> {
  clearJournal();
  clearPatterns();
  forgetLabels();
  forgetProfile();
  await turnOffReminder().catch(() => {});
}

/** For the forms with an email address and a password. */
function enterWith(form: HTMLFormElement, status: string, id: string, logIn: (email: string, key: string) => LoggedIn): void {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    let key: string;
    void enter(
      submitOf(form),
      $(status),
      async () => {
        const email = value(`${id}-email`);
        key = await deriveKey(email, value(`${id}-password`));
        return logIn(email, key);
      },
      () => key,
    );
  });
}
enterWith(joinForm, "join-status", "join", api.join);
enterWith(loginForm, "login-status", "login", api.login);
enterWith(codeForm, "login-status", "code", (email, key) => api.register(value("setup-code"), email, key));
faceIdButton.addEventListener("click", () => enter(faceIdButton, $("login-status"), api.loginWithFaceId));

// ---- Offering Face ID, right after a password was typed ----

async function offerFaceId(key: string): Promise<boolean> {
  if (!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
  if ((await api.readProfile()).passkeys.length > 0) return false;
  // Fetched before the tap, because the iPhone only asks for Face ID right after one.
  const options = await api.prepareFaceId(key);
  const accept = $<HTMLButtonElement>("accept-face-id");
  const status = $("offer-status");
  status.textContent = "";
  accept.disabled = false;
  accept.onclick = async () => {
    accept.disabled = true;
    try {
      await api.addFaceId(options);
      show("capture");
    } catch (error) {
      tell(status, `${api.describeError(error)} You can also do this later, in your profile.`);
      accept.disabled = false;
    }
  };
  show("offer");
  return true;
}
$("decline-face-id").addEventListener("click", () => show("capture"));
