import { FEELINGS, labelKey, MAX_LABEL, MAX_TITLE, MAX_VIVIDNESS, tidyLabel, type Dream, type Label, type LabelKind } from "../shared";
import { knownLabels } from "./answers";
import * as api from "./api";
import { openCard } from "./card";
import { $, button, confirmTap, element, formatDate, formatDuration, formatSize, messageOf, toggleChip } from "./dom";
import { carryOn, chipFor, headline, replaceDream } from "./journal";
import { isPublic } from "./profile";
import { currentView, show, type View } from "./views";

const GROUPS: { heading: string; kinds: LabelKind[]; add: string }[] = [
  { heading: "People", kinds: ["person"], add: "Add a person" },
  { heading: "Places", kinds: ["place"], add: "Add a place" },
  { heading: "Feelings", kinds: ["feeling"], add: "" },
  { heading: "Tags", kinds: ["theme", "object", "event"], add: "Add a tag" },
];

let dream: Dream | undefined;
let editing = false;
let cameFrom: View = "journal";
/** The dreams that led to this one, through "Dreams like this one". */
let trail: Dream[] = [];
let player: HTMLAudioElement | undefined;
const drawing = new Set<string>();

export function openDream(next: Dream, from: View = "journal"): void {
  cameFrom = from;
  trail = [];
  showDream(next);
}

function showDream(next: Dream): void {
  dream = next;
  editing = false;
  closePlayer();
  render();
  show("dream");
  scrollTo(0, 0);
}

/** The server has news about this dream. Never touches a dream that is being edited. */
export function updateOpenDream(next: Dream): void {
  if (dream?.id !== next.id || JSON.stringify(dream) === JSON.stringify(next)) return;
  dream = next;
  if (currentView() === "dream" && !editing) render();
}

function closePlayer(): void {
  if (player) URL.revokeObjectURL(player.src);
  player = undefined;
}

function close(): void {
  const previous = trail.pop();
  if (previous) return showDream(previous);
  dream = undefined;
  closePlayer();
  show(cameFrom);
}

const status = element("p", "status");
status.setAttribute("role", "status");

function render(): void {
  if (!dream) return;
  status.textContent = "";
  const playing = player && !player.paused;
  $("dream").replaceChildren(...(editing ? renderEditor(dream) : renderReader(dream)));
  if (playing && !editing) void player?.play().catch(() => {}); // moving the player on the page pauses it
}

// ---- Reading ----

function renderReader(dream: Dream): HTMLElement[] {
  const hasRecording = dream.audioParts > 0;
  const details = [
    formatDate(dream.recordedAt),
    ...(dream.example
      ? ["made-up example"]
      : [formatDuration(dream.durationMs), hasRecording ? formatSize(dream.audioBytes) : "recording deleted"]),
  ];
  const impression = [
    dream.vividness && `Vividness ${dream.vividness} of ${MAX_VIVIDNESS}`,
    dream.lucid && "You knew you were dreaming",
  ].filter(Boolean);
  const star = toggleChip(dream.starred ? "★ Starred" : "☆ Star", "quiet", dream.starred, () => {
    void change(() => api.starDream(dream.id, !dream.starred));
    return !dream.starred;
  });
  const parts = [
    element("header", "", "", [
      button(trail.length ? "‹ Back" : cameFrom === "patterns" ? "‹ Patterns" : "‹ Dreams", "quiet", close),
      element("div", "", "", [star, button("Edit", "quiet", startEditing)]),
    ]),
    element("p", "when", details.join(" · ")),
    element("h1", "", headline(dream)),
  ];
  if (dream.pictureBytes) parts.push(pictureOf(dream));
  if (dream.transcript) parts.push(element("p", "transcript", dream.transcript));
  if (impression.length) parts.push(element("p", "note", impression.join(" · ")));
  for (const { heading, kinds } of GROUPS) {
    const labels = dream.labels.filter(({ kind }) => kinds.includes(kind));
    if (labels.length) {
      parts.push(element("section", "", "", [element("h2", "", heading), element("div", "chips", "", labels.map(chipFor))]));
    }
  }

  if (isPublic() && !dream.example) parts.push(...renderSharing(dream));

  const actions = element("div", "actions");
  if (player) parts.push(player);
  else if (hasRecording) actions.append(button("Listen", "quiet", (node) => void listen(dream, node)));
  const noWords = dream.status === "transcribed" && !dream.transcript;
  if (dream.error || dream.status === "failed" || (noWords && hasRecording)) {
    if (dream.error) parts.push(element("p", "note", `${dream.transcript ? "No title and tags" : "No text"} yet: ${dream.error}`));
    actions.append(button("Try again", "quiet", () => void carryOn(dream.id, dream)));
  }
  if (dream.transcript) {
    const draw = button(dream.pictureBytes ? "Draw it again" : "Draw this dream", "quiet", () => void drawPicture(dream.id));
    if (drawing.has(dream.id)) {
      draw.textContent = "Drawing…";
      draw.disabled = true;
    }
    actions.append(draw);
  }
  if (dream.transcript || dream.title) actions.append(button("Share", "quiet", () => void openCard(dream)));
  if (dream.pictureBytes) {
    actions.append(
      button("Delete picture", "quiet", (node) =>
        confirmTap(node, "Tap again to delete the picture", () => change(() => api.deletePicture(dream.id))),
      ),
    );
  }
  if (hasRecording && dream.transcript) {
    actions.append(
      button("Delete recording", "quiet", (node) =>
        confirmTap(node, "Tap again: only the text stays", () => {
          closePlayer();
          return change(() => api.deleteRecording(dream.id));
        }),
      ),
    );
  }
  actions.append(
    button("Delete dream", "quiet", (node) =>
      confirmTap(node, "Tap again to delete for good", () =>
        change(async () => {
          await api.deleteDream(dream.id);
          trail = trail.filter(({ id }) => id !== dream.id);
          close();
        }),
      ),
    ),
  );
  // Comes last, so that nothing moves away under a finger when it appears.
  parts.push(actions, status, similar);
  void loadSimilar(dream);
  return parts;
}

/** Only in a public account. In a private one nobody can read anything anyway. */
function renderSharing(dream: Dream): HTMLElement[] {
  const toggle = button("Others can read this", "switch", () => {
    toggle.disabled = true;
    void change(() => api.shareDream(dream.id, !dream.public));
  });
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(dream.public));
  const note = dream.public ? "From an hour after you told it, and never the recording." : "Only you can read this dream.";
  return [element("section", "", "", [toggle, element("p", "note", note)])];
}

// ---- The picture ----

const picture = document.createElement("img");
picture.className = "picture";
let shownPicture = "";

function pictureOf({ id, title, pictureBytes }: Dream): HTMLElement {
  picture.alt = title ? `A picture of “${title}”` : "A picture of this dream";
  const key = `${id}:${pictureBytes}`;
  if (key !== shownPicture) {
    shownPicture = key;
    URL.revokeObjectURL(picture.src);
    picture.removeAttribute("src");
    api.downloadPicture(id).then(
      (blob) => {
        if (shownPicture === key) picture.src = URL.createObjectURL(blob);
      },
      () => {
        if (shownPicture === key) shownPicture = ""; // tried again the next time the dream is shown
      },
    );
  }
  return picture;
}

async function drawPicture(id: string): Promise<void> {
  drawing.add(id);
  if (!editing) render();
  let problem = "";
  try {
    replaceDream(id, await api.drawPicture(id));
  } catch (error) {
    problem = messageOf(error);
  }
  drawing.delete(id);
  // This takes a while, so by now another dream may be open, or this one is being edited.
  if (dream?.id !== id) return;
  if (!editing) render();
  if (problem) status.textContent = problem;
}

// ---- Dreams like this one ----

const similar = element("section", "similar");
let comparedText = "";

async function loadSimilar({ id, transcript }: Dream): Promise<void> {
  const key = `${id}:${transcript}`;
  if (key === comparedText) return;
  comparedText = key;
  similar.replaceChildren();
  if (!transcript) return;
  try {
    let answer = await api.similarDreams(id);
    // The first time, the server may need a few rounds to read all the older dreams.
    while (answer.more && comparedText === key) answer = await api.similarDreams(id);
    if (comparedText !== key || answer.dreams.length === 0) return;
    similar.replaceChildren(
      element("h2", "", "Dreams like this one"),
      ...answer.dreams.map(({ id, recordedAt, title }) => {
        const open = button("", "open", () => void openSimilar(id));
        open.append(element("span", "when", formatDate(recordedAt)), element("span", "headline", title ?? "Untitled dream"));
        return open;
      }),
    );
  } catch {
    if (comparedText === key) comparedText = ""; // only an extra, so it just isn't there this time
  }
}

async function openSimilar(id: string): Promise<void> {
  const from = dream;
  try {
    const next = await api.readDream(id);
    if (!from || dream?.id !== from.id) return;
    trail.push(from);
    showDream(next);
  } catch (error) {
    status.textContent = messageOf(error);
  }
}

async function listen(dream: Dream, node: HTMLButtonElement): Promise<void> {
  node.disabled = true;
  node.textContent = "Loading…";
  try {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = URL.createObjectURL(await api.downloadAudio(dream));
    closePlayer();
    player = audio;
    render();
    await audio.play().catch(() => {}); // iOS may want one more tap, on the player itself
  } catch (error) {
    node.disabled = false;
    node.textContent = "Listen";
    status.textContent = messageOf(error);
  }
}

/** Changes the open dream on the server and shows the result, or what went wrong. */
async function change(work: () => Promise<Dream | void>): Promise<void> {
  const id = dream?.id;
  if (!id) return;
  try {
    replaceDream(id, (await work()) ?? undefined);
  } catch (error) {
    render();
    status.textContent = messageOf(error);
  }
}

// ---- Editing ----

function startEditing(): void {
  editing = true;
  render();
  scrollTo(0, 0);
}

function stopEditing(): void {
  editing = false;
  render();
}

function renderEditor(dream: Dream): HTMLElement[] {
  const title = document.createElement("input");
  title.value = dream.title ?? "";
  title.maxLength = MAX_TITLE;
  const text = document.createElement("textarea");
  if (dream.transcript === null) text.placeholder = "The text appears here by itself. You can also type it.";
  text.value = dream.transcript ?? "";
  text.rows = 10;

  let { vividness, lucid } = dream;
  const levels = Array.from({ length: MAX_VIVIDNESS }, (_, index) => index + 1).map((level) =>
    toggleChip(`${level}`, "chip small", vividness === level, () => {
      vividness = vividness === level ? null : level;
      for (const chip of levels) chip.setAttribute("aria-pressed", String(chip.textContent === `${vividness}`));
      return vividness === level;
    }),
  );
  const lucidChip = toggleChip("I knew I was dreaming", "chip small", lucid, () => (lucid = !lucid));

  const labels = new Map(dream.labels.map((label) => [labelKey(label), label]));
  const groups = GROUPS.map((group) => labelEditor(group, labels));

  const save = button("Save", "primary", async () => {
    for (const { takeInput } of groups) takeInput();
    save.disabled = true;
    try {
      const before = new Set(dream.labels.map(labelKey));
      const saved = await api.editDream(dream.id, {
        ...(title.value.trim() !== (dream.title ?? "") && { title: title.value }),
        ...(text.value.trim() !== (dream.transcript ?? "") && { transcript: text.value }),
        ...(vividness !== dream.vividness && { vividness }),
        ...(lucid !== dream.lucid && { lucid }),
        addLabels: [...labels.values()].filter((label) => !before.has(labelKey(label))),
        removeLabels: dream.labels.filter((label) => !labels.has(labelKey(label))),
      });
      editing = false;
      replaceDream(dream.id, saved);
      render();
      // A text you typed yourself can get its title and tags right away.
      if (saved.status === "transcribed" && saved.transcript) void carryOn(dream.id);
    } catch (error) {
      save.disabled = false;
      status.textContent = messageOf(error);
    }
  });

  return [
    element("header", "", "", [button("Cancel", "quiet", stopEditing)]),
    labelled("Title", title),
    labelled("Dream", text),
    ...groups.map(({ section }) => section),
    element("section", "", "", [element("h2", "", "Vividness, from blurry to like real life"), element("div", "chips", "", levels)]),
    element("section", "", "", [element("h2", "", "Lucid"), element("div", "chips", "", [lucidChip])]),
    save,
    status,
  ];
}

function labelled(name: string, field: HTMLElement): HTMLElement {
  const label = element("label", "field", name);
  label.append(field);
  return label;
}

function labelEditor(group: (typeof GROUPS)[number], labels: Map<string, Label>) {
  const chips = element("div", "chips");
  const section = element("section", "", "", [element("h2", "", group.heading), chips]);
  const [kind] = group.kinds as [LabelKind];

  if (kind === "feeling") {
    for (const name of FEELINGS) {
      const key = labelKey({ kind, name });
      chips.append(
        toggleChip(name, "chip small", labels.has(key), () => {
          if (!labels.delete(key)) labels.set(key, { kind, name });
          return labels.has(key);
        }),
      );
    }
    return { section, takeInput: () => {} };
  }

  const renderChips = () =>
    chips.replaceChildren(
      ...[...labels].filter(([, label]) => group.kinds.includes(label.kind)).map(([key, { name }]) => {
        const chip = button(`${name}  ✕`, "chip small", () => {
          labels.delete(key);
          renderChips();
        });
        chip.setAttribute("aria-label", `Remove ${name}`);
        return chip;
      }),
    );

  const input = document.createElement("input");
  input.placeholder = group.add;
  input.setAttribute("aria-label", group.add);
  input.maxLength = MAX_LABEL;
  input.enterKeyHint = "done";
  const suggestions = element("datalist");
  suggestions.id = `known-${kind}`;
  for (const { name } of knownLabels().filter((label) => group.kinds.includes(label.kind))) {
    suggestions.append(new Option(name, name));
  }
  input.setAttribute("list", suggestions.id);

  // Also called when saving, so a name that was typed but not yet added isn't lost.
  const takeInput = () => {
    const name = tidyLabel(input.value);
    input.value = "";
    if (!name) return;
    // Keep the existing kind if it's already there, for example as an object rather than a theme.
    const existing = [...labels.values(), ...knownLabels()].find(
      (label) => group.kinds.includes(label.kind) && label.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    const label = existing ?? { kind, name };
    labels.set(labelKey(label), label);
    renderChips();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    takeInput();
  });

  renderChips();
  section.append(element("div", "add", "", [input, button("Add", "quiet", takeInput)]), suggestions);
  return { section, takeInput };
}
