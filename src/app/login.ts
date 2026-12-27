import * as api from "./api";
import { syncAndReport } from "./capture";
import { $, tell } from "./dom";
import { deriveKey } from "./password";
import { refreshProfile } from "./profile";
import { currentView, onShow, setKnown, show } from "./views";

const status = $("login-status");
const loginForm = $<HTMLFormElement>("login-form");
const registerForm = $<HTMLFormElement>("register-form");
const registering = $<HTMLDetailsElement>("register");
const faceIdButton = $<HTMLButtonElement>("login-face-id");
const value = (id: string) => $<HTMLInputElement>(id).value;

onShow("login", () => {
  loginForm.reset();
  registerForm.reset();
  registering.open = false;
  showOffer(false);
  status.textContent = "";
});

registering.addEventListener("toggle", () => (loginForm.hidden = faceIdButton.hidden = registering.open));

/** Logs in or registers, then carries on with whatever was waiting for it. `work` returns the key of the password. */
async function enter(button: HTMLButtonElement, work: () => Promise<string | void>): Promise<void> {
  button.disabled = true;
  status.textContent = "";
  try {
    const key = await work();
    setKnown(true);
    void refreshProfile();
    void syncAndReport();
    const offered = key !== undefined && (await offerFaceId(key).catch(() => false));
    if (!offered && currentView() === "login") show("capture");
  } catch (error) {
    tell(status, api.describeError(error));
  } finally {
    button.disabled = false;
  }
}

faceIdButton.addEventListener("click", () => enter(faceIdButton, api.loginWithFaceId));

loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void enter(loginForm.querySelector<HTMLButtonElement>("[type=submit]")!, async () => {
    const key = await deriveKey(value("login-email"), value("login-password"));
    await api.login(value("login-email"), key);
    return key;
  });
});

registerForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void enter(registerForm.querySelector<HTMLButtonElement>("[type=submit]")!, async () => {
    const key = await deriveKey(value("register-email"), value("register-password"));
    await api.register(value("setup-code"), value("register-email"), key);
    return key;
  });
});

// ---- Offering Face ID, right after logging in with the password ----

function showOffer(offering: boolean): void {
  $("login-ways").hidden = offering;
  $("face-id-offer").hidden = !offering;
}

async function offerFaceId(key: string): Promise<boolean> {
  if (!(await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
  if ((await api.readProfile()).passkeys.length > 0) return false;
  // Fetched before the tap, because the iPhone only asks for Face ID right after one.
  const options = await api.prepareFaceId(key);
  const accept = $<HTMLButtonElement>("accept-face-id");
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
  showOffer(true);
  return true;
}
$("decline-face-id").addEventListener("click", () => show("capture"));
