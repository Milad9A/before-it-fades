// Dreams of people with a public account. Nothing of it is kept on the phone.

import { ANIMALS, type Person, type PublicDream } from "../shared";
import * as api from "./api";
import { $, button, element, formatDay, messageOf } from "./dom";
import { currentView, onShow, show } from "./views";

let dreams: PublicDream[] = [];
/** Only the dreams of this person, or of everybody. */
let person: Person | undefined;
let request = 0;
/** Coming back from a dream, the list stays as it was. */
let returning = false;

const status = $("discover-status");
const older = $<HTMLButtonElement>("older-public");
const nameOf = ({ name }: Person) => name || "Somebody";

function faceOf({ account, picture }: Person): HTMLImageElement {
  const face = element("img", "avatar") as HTMLImageElement;
  face.src = ANIMALS.includes(picture) ? `/animal-${picture}.svg` : `/api/public/photo/${account}`;
  face.alt = "";
  face.width = face.height = 32;
  return face;
}

/** Opens the page of one person. Without anybody, it's everybody again. */
export function discover(next?: Person): void {
  person = next;
  dreams = [];
  show("discover");
  scrollTo(0, 0);
}

export function clearDiscover(): void {
  request++;
  person = undefined;
  dreams = [];
  $("public-dream").replaceChildren();
  render();
}

async function load(before?: number): Promise<void> {
  const number = ++request;
  render();
  status.textContent = dreams.length ? "" : "Loading…";
  older.disabled = true;
  try {
    const page = await api.listPublic(person?.account, before);
    if (number !== request) return;
    dreams = before ? [...dreams, ...page.dreams] : page.dreams;
    older.hidden = !page.more;
    status.textContent = dreams.length
      ? ""
      : person
        ? "Nothing to read here at the moment."
        : "Nobody shares their dreams yet. If you want to be the first, make your account public in your profile.";
  } catch (error) {
    if (number !== request) return;
    if (error instanceof api.ApiError && error.status === 401) {
      if (currentView() === "discover") show("login");
      return;
    }
    status.textContent = messageOf(error);
  }
  older.disabled = false;
  render();
}

function render(): void {
  $("discover-title").textContent = person ? nameOf(person) : "Discover";
  $("discover-back").hidden = !person;
  $("public-dreams").replaceChildren(...dreams.map(renderDream));
}

function byline(dream: PublicDream): HTMLElement {
  const link = button("", "byline", () => discover(dream.person));
  link.append(faceOf(dream.person), element("span", "", nameOf(dream.person)));
  return link;
}

const whenOf = ({ recordedAt, lucid }: PublicDream) => [formatDay(recordedAt), lucid && "Lucid"].filter(Boolean).join(" · ");

function renderDream(dream: PublicDream): HTMLElement {
  const open = button("", "open", () => read(dream));
  open.append(
    element("span", "when", whenOf(dream)),
    element("span", "headline", dream.title ?? "Untitled dream"),
    element("span", "snippet", dream.transcript),
  );
  return element("li", "dream", "", person ? [open] : [byline(dream), open]);
}

// ---- Reading one ----

let pictureUrl = "";

function read(dream: PublicDream): void {
  const parts = [
    element("header", "", "", [button(person ? `‹ ${nameOf(person)}` : "‹ Discover", "quiet", close)]),
    byline(dream),
    element("p", "when", whenOf(dream)),
    element("h1", "", dream.title ?? "Untitled dream"),
  ];
  if (dream.pictureBytes) parts.push(pictureOf(dream));
  parts.push(element("p", "transcript", dream.transcript));
  const labels = dream.labels.map(({ name }) => element("span", "chip small", name));
  if (labels.length) parts.push(element("div", "chips", "", labels));
  $("public-dream").replaceChildren(...parts);
  show("public-dream");
}

function close(): void {
  returning = true;
  show("discover");
}

function pictureOf({ id, title }: PublicDream): HTMLElement {
  const picture = element("img", "picture") as HTMLImageElement;
  picture.alt = title ? `A picture of “${title}”` : "A picture of this dream";
  api.downloadPublicPicture(id).then(
    (blob) => {
      URL.revokeObjectURL(pictureUrl);
      picture.src = pictureUrl = URL.createObjectURL(blob);
    },
    () => picture.remove(),
  );
  return picture;
}

onShow("discover", () => {
  if (!returning) void load();
  returning = false;
});
$("discover-back").addEventListener("click", () => discover());
older.addEventListener("click", () => void load(dreams.at(-1)?.recordedAt));
