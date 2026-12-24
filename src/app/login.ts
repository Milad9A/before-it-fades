import * as api from "./api";
import { syncAndReport } from "./capture";
import { $ } from "./dom";
import { currentView, setKnown, show } from "./views";

export function describeLoginError(error: unknown): string {
  if (error instanceof api.ApiError) return error.message;
  const name = (error as { name?: string }).name;
  if (name === "InvalidStateError") return "This phone already has the passkey. Use the login button instead.";
  if (name === "NotAllowedError" || name === "AbortError") return "Cancelled. Tap to try again.";
  return `The passkey didn’t work (${name ?? "unknown error"}).`;
}

/** Logs in or registers, then carries on with whatever was waiting for it. */
export async function enter(work: () => Promise<void>): Promise<void> {
  await work();
  setKnown(true);
  if (currentView() === "login") show("capture");
  await syncAndReport();
}

async function enterFromForm(work: () => Promise<void>, button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  $("login-status").textContent = "";
  try {
    await enter(work);
  } catch (error) {
    $("login-status").textContent = describeLoginError(error);
  } finally {
    button.disabled = false;
  }
}

const loginButton = $<HTMLButtonElement>("login-button");
loginButton.addEventListener("click", () => enterFromForm(api.login, loginButton));

$("register-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $<HTMLInputElement>("setup-code");
  void enterFromForm(async () => {
    await api.register(input.value);
    input.value = "";
  }, $("register-form").querySelector("button")!);
});
