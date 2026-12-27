// Your name and picture, who can read your dreams, and how you log in.

import { ANIMALS, tidyUsername, type Passkey, type Profile } from "../shared";
import * as api from "./api";
import { discover } from "./discover";
import { $, button, confirmTap, element, messageOf, tell } from "./dom";
import { deriveKey } from "./password";
import { onShow, show } from "./views";

type Shown = Pick<Profile, "name" | "username" | "picture" | "email" | "public" | "followers">;

/** Kept on the phone, so your picture is there at once and without a connection. */
const KEPT = "profile";
const NOBODY: Shown = { name: "", username: null, picture: ANIMALS[0]!, email: null, public: false, followers: 0 };
let shown: Shown = { ...NOBODY, ...JSON.parse(localStorage.getItem(KEPT) ?? "{}") };
let profile: Profile | undefined;

const nameInput = $<HTMLInputElement>("name");
const usernameInput = $<HTMLInputElement>("username");
const usernameNote = $("username-note");
const USERNAME_NOTE = "Letters, numbers and _. Others can find you by it once your account is public.";
const photoInput = $<HTMLInputElement>("photo");
const status = $("profile-status");
const loginForm = $<HTMLFormElement>("change-login");
const faceIdForm = $<HTMLFormElement>("face-id-form");
const value = (id: string) => $<HTMLInputElement>(id).value;

$("open-profile").addEventListener("click", () => show("profile"));
$("close-profile").addEventListener("click", () => show("settings"));

onShow("profile", () => {
  status.textContent = "";
  usernameNote.textContent = USERNAME_NOTE;
  closeForms();
  askToGoPublic(false);
  void refreshProfile().then((problem) => (status.textContent = problem ?? ""));
});

/** Returns what went wrong, if anything did. */
export async function refreshProfile(): Promise<string | undefined> {
  try {
    showProfile(await api.readProfile());
  } catch (error) {
    return messageOf(error);
  }
}

export const currentProfile = () => ({ name: shown.name, pictureUrl: pictureUrl(shown.picture) });
export const isPublic = () => shown.public;

export function forgetProfile(): void {
  localStorage.removeItem(KEPT);
  profile = undefined;
  shown = NOBODY;
  render();
}

function showProfile(next: Profile): void {
  profile = next;
  const { name, username, picture, email, public: isPublic, followers } = next;
  shown = { name, username, picture, email, public: isPublic, followers };
  localStorage.setItem(KEPT, JSON.stringify(shown));
  render();
}

// ---- Name and picture ----

let photo: { picture: string; url: string } | undefined;

function pictureUrl(picture: string): string {
  if (ANIMALS.includes(picture)) return `/animal-${picture}.svg`;
  if (photo?.picture !== picture) {
    if (photo) URL.revokeObjectURL(photo.url);
    photo = { picture, url: URL.createObjectURL(new Blob([api.fromBase64(picture)], { type: "image/jpeg" })) };
  }
  return photo.url;
}

const animals = ANIMALS.map((animal) => {
  const image = element("img") as HTMLImageElement;
  image.src = pictureUrl(animal);
  image.alt = "";
  const node = button("", "animal", () => void save({ picture: animal }));
  node.setAttribute("aria-label", animal[0]!.toUpperCase() + animal.slice(1));
  node.append(image);
  return node;
});
$("animals").append(...animals);

function render(): void {
  const { name, username, picture, email } = shown;
  for (const image of document.querySelectorAll<HTMLImageElement>("img.avatar")) image.src = pictureUrl(picture);
  $("profile-name").textContent = name || "Your profile";
  $("profile-email").textContent = email ?? "Name, picture and login";
  if (document.activeElement !== nameInput) nameInput.value = name;
  if (document.activeElement !== usernameInput) usernameInput.value = username ?? "";
  for (const [index, node] of animals.entries()) node.setAttribute("aria-pressed", String(ANIMALS[index] === picture));
  renderPrivacy();
  if (profile) renderLogin(profile);
}

async function save(change: { name?: string; picture?: string }): Promise<void> {
  try {
    showProfile(await api.saveProfile(change));
    status.textContent = "Saved.";
  } catch (error) {
    status.textContent = messageOf(error);
  }
}

nameInput.addEventListener("change", () => void save({ name: nameInput.value }));
$<HTMLFormElement>("name-form").addEventListener("submit", (event) => {
  event.preventDefault();
  nameInput.blur(); // closes the keyboard, and saves
});

/** Set after tapping Public without a username. */
let wantsPublic = false;

usernameInput.addEventListener("change", async () => {
  usernameNote.textContent = "Saving…";
  try {
    showProfile(await api.saveProfile({ username: tidyUsername(usernameInput.value) }));
    usernameInput.value = shown.username ?? "";
    usernameNote.textContent = shown.username ? `Saved. You’re @${shown.username} now.` : USERNAME_NOTE;
    if (wantsPublic && shown.username) {
      askToGoPublic(true);
      goPublic.scrollIntoView({ block: "center" });
    }
  } catch (error) {
    usernameNote.textContent = messageOf(error); // what was typed stays there, so it can be changed
  }
});
$<HTMLFormElement>("username-form").addEventListener("submit", (event) => {
  event.preventDefault();
  usernameInput.blur();
});

$("choose-photo").addEventListener("click", () => photoInput.click());
photoInput.addEventListener("change", async () => {
  const file = photoInput.files?.[0];
  photoInput.value = ""; // so the same photo can be chosen again
  if (!file) return;
  status.textContent = "Saving…";
  try {
    await save({ picture: await shrink(file) });
  } catch {
    status.textContent = "This picture can’t be opened. Please try another one.";
  }
});

/** The middle of the photo as a small square. Drawing it anew also leaves out where and when it was taken. */
async function shrink(file: File): Promise<string> {
  const SIDE = 384;
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const crop = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIDE;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#0f141e"; // behind pictures that are partly see-through
    context.fillRect(0, 0, SIDE, SIDE);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, SIDE, SIDE);
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1]!;
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

// ---- Private or public ----

const goPublic = $("go-public");

function renderPrivacy(): void {
  $("private").setAttribute("aria-pressed", String(!shown.public));
  $("public").setAttribute("aria-pressed", String(shown.public));
  $("privacy-note").textContent = shown.public
    ? `Everybody with an account can read the dreams that you share. You decide for each dream, when you open it. ${followers()}`
    : "Only you can read your dreams.";
  $("privacy-note").hidden = !goPublic.hidden;
  $("see-public").hidden = $("capture-public").hidden = !shown.public;
}

function followers(): string {
  const { followers } = shown;
  return followers === 0 ? "Nobody follows you yet." : followers === 1 ? "1 person follows you." : `${followers} people follow you.`;
}

function askToGoPublic(asking: boolean): void {
  wantsPublic = false;
  goPublic.hidden = !asking;
  $("public-status").textContent = "";
  renderPrivacy();
}

async function changePrivacy(isPublic: boolean, older = false): Promise<void> {
  const buttons = goPublic.querySelectorAll("button");
  for (const node of buttons) node.disabled = true;
  try {
    const changed = await api.setPublic(isPublic, older);
    askToGoPublic(false);
    showProfile(changed);
  } catch (error) {
    tell($("public-status"), `That didn’t work: ${messageOf(error)}`);
  }
  for (const node of buttons) node.disabled = false;
}

$("private").addEventListener("click", () => {
  askToGoPublic(false);
  if (shown.public) void changePrivacy(false);
});
$("public").addEventListener("click", () => {
  if (shown.public) return;
  if (shown.username) return askToGoPublic(true);
  wantsPublic = true;
  usernameNote.textContent = "Choose a username first. It’s how others find you.";
  usernameInput.focus();
  usernameInput.scrollIntoView({ block: "center" });
});
$("share-new").addEventListener("click", () => changePrivacy(true));
$("share-older").addEventListener("click", () => changePrivacy(true, true));
$("stay-private").addEventListener("click", () => askToGoPublic(false));
$("see-public").addEventListener("click", () => {
  if (!profile) return;
  const { account, name, username, picture } = profile;
  discover({ account, name, username, picture: ANIMALS.includes(picture) ? picture : "photo", following: false });
});

// ---- Email and password ----

const openLoginForm = $<HTMLButtonElement>("open-change-login");

function closeForms(): void {
  loginForm.hidden = faceIdForm.hidden = true;
  loginForm.reset();
  faceIdForm.reset();
  $("login-change-status").textContent = $("face-id-status").textContent = "";
  addFaceIdButton.hidden = false;
  addFaceIdButton.textContent = "Add Face ID";
  addFaceIdButton.onclick = () => void startAddingFaceId();
}

function renderLogin({ email, needsPassword, passkeys }: Profile): void {
  $("current-email").textContent = email ?? "You don’t have a password yet. With one, you can also log in without Face ID.";
  openLoginForm.textContent = email ? "Change email or password" : "Add an email and a password";
  openLoginForm.hidden = $("current-email").hidden = !loginForm.hidden;
  for (const node of loginForm.querySelectorAll<HTMLElement>(".current")) node.hidden = !needsPassword;
  $<HTMLInputElement>("change-current").required = needsPassword;
  $<HTMLInputElement>("change-password").required = !needsPassword;
  $("change-password-label").textContent = needsPassword ? "New password, or empty to keep it" : "New password";
  renderPasskeys(passkeys, email !== null);
}

openLoginForm.addEventListener("click", () => {
  if (!profile) return;
  loginForm.hidden = false;
  $<HTMLInputElement>("change-email").value = profile.email ?? "";
  renderLogin(profile);
});

$("cancel-change-login").addEventListener("click", () => {
  closeForms();
  render();
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!profile) return;
  const submit = loginForm.querySelector<HTMLButtonElement>("[type=submit]")!;
  const message = $("login-change-status");
  submit.disabled = true;
  message.textContent = "";
  try {
    const email = value("change-email");
    const current = profile.needsPassword ? value("change-current") : "";
    const currentKey = profile.needsPassword ? await deriveKey(profile.email!, current) : undefined;
    const key = await deriveKey(email, value("change-password") || current);
    const changed = await api.changeLogin(email, key, currentKey);
    closeForms();
    showProfile(changed);
    tell(message, "Saved. Your other devices have to log in again.");
  } catch (error) {
    tell(message, messageOf(error));
  } finally {
    submit.disabled = false;
  }
});

// ---- Face ID ----

const addFaceIdButton = $<HTMLButtonElement>("add-face-id");

function renderPasskeys(passkeys: Passkey[], hasPassword: boolean): void {
  $("face-id-note").textContent = passkeys.length
    ? "You can log in with Face ID on devices that have one of these passkeys."
    : "Log in with a look instead of typing. It’s kept in your iPhone’s passwords.";
  $("passkeys").replaceChildren(
    ...passkeys.map(({ id, createdAt, current }) => {
      const added = new Date(createdAt).toLocaleDateString(undefined, { dateStyle: "medium" });
      const row = element("li", "", "", [element("span", "note", `Added ${added}${current ? " · in use here" : ""}`)]);
      if (hasPassword || !current) {
        row.append(
          button("Remove", "quiet", (node) =>
            confirmTap(node, "Tap again to remove", () => changeFaceId(() => api.removePasskey(id))),
          ),
        );
      }
      return row;
    }),
  );
}

async function changeFaceId(work: () => Promise<Profile>): Promise<void> {
  const message = $("face-id-status");
  addFaceIdButton.disabled = true;
  message.textContent = "";
  try {
    showProfile(await work());
  } catch (error) {
    tell(message, api.describeError(error));
  } finally {
    addFaceIdButton.disabled = false;
  }
}

async function startAddingFaceId(): Promise<void> {
  if (!profile) return;
  if (profile.needsPassword) {
    faceIdForm.hidden = false;
    addFaceIdButton.hidden = true;
    $("face-id-password").focus();
    return;
  }
  await changeFaceId(async () => api.addFaceId(await api.prepareFaceId()));
}

faceIdForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = faceIdForm.querySelector<HTMLButtonElement>("[type=submit]")!;
  submit.disabled = true;
  try {
    const options = await api.prepareFaceId(await deriveKey(profile!.email!, value("face-id-password")));
    closeForms();
    // The iPhone only asks for Face ID right after a tap, so it needs its own one.
    addFaceIdButton.textContent = "Turn on Face ID";
    addFaceIdButton.onclick = () =>
      changeFaceId(async () => {
        const changed = await api.addFaceId(options);
        closeForms();
        return changed;
      });
  } catch (error) {
    tell($("face-id-status"), messageOf(error));
  } finally {
    submit.disabled = false;
  }
});

closeForms();
render();
