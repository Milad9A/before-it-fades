// The switch and the time for the reminder. Sending it is up to the server (src/worker/reminders.ts).

import { isKnown } from "./account";
import * as api from "./api";
import { $, messageOf } from "./dom";

interface Kept {
  time: string;
  timeZone: string;
  endpoint: string;
}

const KEPT = "reminder";
const kept = (): Kept | undefined => JSON.parse(localStorage.getItem(KEPT) ?? "null") ?? undefined;
const supported = "PushManager" in window && "Notification" in window && "serviceWorker" in navigator;

const toggle = $<HTMLButtonElement>("reminder");
const time = $<HTMLInputElement>("reminder-time");
const tryButton = $<HTMLButtonElement>("try-reminder");
const note = $("reminder-note");
let publicKey: string | undefined;

/** One change after the other, so that the last one wins. */
let queue = Promise.resolve();
function change(work: () => Promise<string | void>): void {
  toggle.disabled = true;
  queue = queue.then(async () => {
    let message: string | void;
    try {
      message = await work();
    } catch (error) {
      message = messageOf(error);
    }
    render(message ?? undefined);
  });
}

function render(message?: string): void {
  const on = kept() !== undefined;
  toggle.disabled = !supported;
  toggle.setAttribute("aria-checked", String(on));
  $("reminder-details").hidden = !on;
  if (on) time.value = kept()!.time;
  note.textContent =
    message ??
    (!supported
      ? "This works in the app on your Home Screen, not in the browser."
      : on
        ? "It comes within five minutes of this time, and not on days when you’ve already told a dream."
        : "A notification at a time you choose, in case you forget to open the app.");
}

/** Settings are open: checks that the phone and the server still agree. */
export function showReminder(): void {
  render();
  if (!supported) return;
  change(async () => {
    publicKey = await api.readPushKey();
    if (!kept()) return;
    const subscription = Notification.permission === "granted" ? await currentSubscription() : null;
    if (subscription) return save({ ...kept()!, endpoint: subscription.endpoint });
    localStorage.removeItem(KEPT);
    return "The iPhone turned the notifications off. Turn the reminder on again if you still want it.";
  });
}

/** After a flight, or when the phone got a new address for its notifications, the server has to know. */
export async function refreshReminder(): Promise<void> {
  const before = kept();
  if (!before || !supported || !isKnown()) return;
  const endpoint = (await currentSubscription())?.endpoint;
  if (endpoint && (endpoint !== before.endpoint || localTimeZone() !== before.timeZone)) await save({ ...before, endpoint });
}

const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const currentSubscription = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();

async function save({ time, endpoint }: Pick<Kept, "time" | "endpoint">): Promise<void> {
  const reminder = { time, endpoint, timeZone: localTimeZone() };
  await api.saveReminder(reminder);
  localStorage.setItem(KEPT, JSON.stringify(reminder));
}

async function turnOn(permission: NotificationPermission): Promise<string | void> {
  if (permission !== "granted") {
    return "Notifications aren’t allowed. In the iPhone’s Settings, open Notifications, then Before It Fades, and allow them.";
  }
  publicKey ??= await api.readPushKey();
  await (await currentSubscription())?.unsubscribe(); // it may belong to an older key
  const { pushManager } = await navigator.serviceWorker.ready;
  const { endpoint } = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  await save({ time: time.value || "07:00", endpoint });
}

/** Also when logging out. */
export async function turnOffReminder(): Promise<void> {
  const before = kept();
  if (!before) return;
  // The phone first: from then on nothing arrives, even if the server can't be reached.
  await (await currentSubscription())?.unsubscribe();
  localStorage.removeItem(KEPT);
  await api.deleteReminder(before.endpoint);
}

toggle.addEventListener("click", () => {
  if (kept()) return change(turnOffReminder);
  // The question has to be asked right in the tap, or the iPhone doesn't show it.
  const permission = Notification.requestPermission();
  change(async () => turnOn(await permission));
});

time.addEventListener("change", () => {
  const before = kept();
  if (before && time.value) change(() => save({ ...before, time: time.value }));
});

tryButton.addEventListener("click", () =>
  change(async () => {
    await api.tryReminder(kept()!.endpoint);
    return "Sent. It should be here in a moment.";
  }),
);
