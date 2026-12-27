// Dreams of people with a public account. Nothing of it is kept on the phone.

import { ANIMALS, type Person, type PublicDream } from "../shared";
import { currentAccount } from "./account";
import * as api from "./api";
import { $, button, element, formatDay, messageOf } from "./dom";
import { currentView, onShow, show } from "./views";

let dreams: PublicDream[] = [];
/** Whoever was found, or the people you follow. */
let people: Person[] = [];
/** The page of one person. Without one, it's the words you search for, or else everybody or the people you follow. */
let person: Person | undefined;
let words = "";
let onlyFollowing = false;
let request = 0;
/** Coming back from a dream, the list stays as it was. */
let returning = false;

const status = $("discover-status");
const older = $<HTMLButtonElement>("older-public");
const searchInput = $<HTMLInputElement>("find-people");
const followButton = $<HTMLButtonElement>("follow");
const handleOf = ({ username }: Person) => (username ? `@${username}` : "");
const nameOf = (person: Person) => person.name || handleOf(person) || "Somebody";

function faceOf({ account, picture }: Person, size: number): HTMLImageElement {
  const face = element("img", "face") as HTMLImageElement;
  face.src = ANIMALS.includes(picture) ? `/animal-${picture}.svg` : `/api/public/photo/${account}`;
  face.alt = "";
  face.width = face.height = size;
  return face;
}

/** Opens the page of one person. Without anybody, it's back to where you were in Discover. */
export function discover(next?: Person): void {
  person = next;
  dreams = [];
  show("discover");
  scrollTo(0, 0);
}

export function clearDiscover(): void {
  request++;
  person = undefined;
  words = searchInput.value = "";
  onlyFollowing = false;
  dreams = [];
  people = [];
  $("public-dream").replaceChildren();
  render();
}

async function load(before?: number): Promise<void> {
  const number = ++request;
  render();
  status.textContent = dreams.length || people.length ? "" : "Loading…";
  older.disabled = true;
  try {
    const [found, page]: [Person[], api.PublicPage] = await Promise.all([
      person || !(words || onlyFollowing) ? [] : before ? people : api.findPeople(words),
      words && !person ? { dreams: [], more: false } : api.listPublic(person ? { account: person.account } : { following: onlyFollowing }, before),
    ]);
    if (number !== request) return;
    people = found;
    dreams = before ? [...dreams, ...page.dreams] : page.dreams;
    older.hidden = !page.more;
    if (person && page.person) person = page.person;
    status.textContent = dreams.length ? "" : whyEmpty(page.person === null);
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

function whyEmpty(isPrivate: boolean): string {
  if (person) return isPrivate ? "This account is private." : "Nothing to read here at the moment.";
  if (words) return people.length ? "" : "Nobody found. Only people with a public account can be found.";
  if (onlyFollowing) {
    return people.length
      ? "They haven’t shared any dreams yet."
      : "You don’t follow anybody yet. Search for people, or tap a name above a dream, and then Follow.";
  }
  return "Nobody shares their dreams yet. If you want to be the first, make your account public in your profile.";
}

function render(): void {
  $("discover-title").textContent = person ? nameOf(person) : "Discover";
  $("discover-back").hidden = !person;
  $("discover-tools").hidden = !!person;
  $("discover-choice").hidden = words !== "";
  $("everybody").setAttribute("aria-pressed", String(!onlyFollowing));
  $("following").setAttribute("aria-pressed", String(onlyFollowing));
  $("about-person").hidden = !person;
  if (person) {
    $("about-person").replaceChildren(faceOf(person, 72), element("span", "", person.name ? handleOf(person) : ""));
  }
  followButton.hidden = !person || person.account === currentAccount();
  followButton.textContent = person?.following ? "Following" : "Follow";
  followButton.setAttribute("aria-pressed", String(!!person?.following));
  $("people").className = words ? "" : "side-by-side";
  $("people").replaceChildren(...(person ? [] : people.map((one) => element("li", "", "", [byline(one)]))));
  $("public-dreams").replaceChildren(...dreams.map(renderDream));
}

followButton.addEventListener("click", async () => {
  const { account, following } = person!;
  followButton.disabled = true;
  try {
    const now = await api.follow(account, !following);
    if (person?.account === account) person = { ...person, ...now };
    status.textContent = dreams.length ? "" : whyEmpty(false);
    render();
  } catch (error) {
    status.textContent = messageOf(error);
  }
  followButton.disabled = false;
});

// ---- Finding people ----

let typing: number | undefined;
searchInput.addEventListener("input", () => {
  clearTimeout(typing);
  typing = window.setTimeout(() => {
    words = searchInput.value.trim();
    change();
  }, 250);
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") searchInput.blur(); // puts the keyboard away
});

function change(): void {
  dreams = [];
  people = [];
  older.hidden = true;
  void load();
}

for (const id of ["everybody", "following"]) {
  $(id).addEventListener("click", () => {
    if (onlyFollowing === (id === "following")) return;
    onlyFollowing = !onlyFollowing;
    change();
  });
}

// ---- Dreams ----

function byline(person: Person): HTMLElement {
  const link = button("", "byline", () => discover(person));
  link.append(faceOf(person, 32), element("span", "", nameOf(person)));
  if (person.name && person.username) link.append(element("span", "handle", handleOf(person)));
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
  return element("li", "dream", "", person ? [open] : [byline(dream.person), open]);
}

// ---- Reading one ----

let pictureUrl = "";

function read(dream: PublicDream): void {
  const parts = [
    element("header", "", "", [button(person ? `‹ ${nameOf(person)}` : "‹ Discover", "quiet", close)]),
    byline(dream.person),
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
