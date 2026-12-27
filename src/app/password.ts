import { tidyEmail } from "../shared";

const ROUNDS = 600_000;

/**
 * Turns the password into the key that logs in. This is slow on purpose, and happens on the phone because the
 * server doesn't have the time for it. The password itself never leaves the phone.
 * Changing anything here makes every password stop working.
 */
export async function deriveKey(email: string, password: string): Promise<string> {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const material = await crypto.subtle.importKey("raw", bytes(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const salt = bytes(`before-it-fades:${tidyEmail(email)}`);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, material, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// Every password field gets a button to look at what was typed.
for (const input of document.querySelectorAll<HTMLInputElement>("input[type=password]")) {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "quiet";
  const label = () => {
    toggle.textContent = input.type === "password" ? "Show" : "Hide";
    toggle.setAttribute("aria-label", `${toggle.textContent} password`);
  };
  toggle.onclick = () => {
    input.type = input.type === "password" ? "text" : "password";
    label();
  };
  input.form!.addEventListener("reset", () => {
    input.type = "password";
    label();
  });
  label();
  const row = document.createElement("div");
  row.className = "add";
  input.replaceWith(row);
  row.append(input, toggle);
}
