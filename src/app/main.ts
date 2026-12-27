import * as api from "./api";
import { isBusy, syncAndReport, syncIfIdle } from "./capture";
import { $ } from "./dom";
import "./login";
import "./patterns";
import { refreshProfile } from "./profile";
import { refreshReminder } from "./reminder";
import "./settings";
import { currentView, isKnown, setKnown, show } from "./views";

async function start(): Promise<void> {
  const onIphoneInSafari = (navigator as { standalone?: boolean }).standalone === false && navigator.maxTouchPoints > 0;
  $("install-hint").hidden = !onIphoneInSafari;

  if (isKnown()) {
    show("capture");
    void refreshProfile();
    void refreshReminder().catch(() => {});
    return syncAndReport();
  }
  try {
    await api.checkSession();
    setKnown(true);
    show("capture");
    void refreshProfile();
  } catch {
    show("login");
  }
}

let outdated = false;

/** Loads a new version, but never while a dream could be lost or something is being filled in. */
function reloadIfOutdated(): void {
  const view = currentView();
  if (outdated && !isBusy() && (view === "capture" || view === "journal" || view === "patterns")) location.reload();
}

function wakeUp(): void {
  if (document.hidden) return;
  reloadIfOutdated();
  syncIfIdle();
  void navigator.serviceWorker?.getRegistration().then((registration) => registration?.update().catch(() => {}));
}
document.addEventListener("visibilitychange", wakeUp);
window.addEventListener("online", wakeUp);

if ("serviceWorker" in navigator) {
  const updating = navigator.serviceWorker.controller !== null;
  void navigator.serviceWorker.register("/sw.js").catch((error) => console.error("Offline support failed", error));
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    outdated = updating;
    if (currentView() === "capture") reloadIfOutdated();
  });
  // Somebody tapped the reminder while the app was still open. A dream that is being edited stays there.
  navigator.serviceWorker.addEventListener("message", () => {
    const view = currentView();
    if (view === "journal" || view === "patterns") show("capture");
  });
}

void start();
