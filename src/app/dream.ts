import { FEELINGS, labelKey, MAX_LABEL, MAX_TITLE, tidyLabel, type Dream, type Label, type LabelKind } from "../shared";
import { knownLabels } from "./answers";
import * as api from "./api";
import { $, button, element, formatDate, formatDuration, formatSize, messageOf } from "./dom";
import { carryOn, chipFor, headline, replaceDream } from "./journal";
import { currentView, show } from "./views";

const GROUPS: { heading: string; kinds: LabelKind[]; add: string }[] = [
  { heading: "People", kinds: ["person"], add: "Add a person" },
  { heading: "Places", kinds: ["place"], add: "Add a place" },
  { heading: "Feelings", kinds: ["feeling"], add: "" },
  { heading: "Tags", kinds: ["theme", "object", "event"], add: "Add a tag" },
];

let dream: Dream | undefined;
let editing = false;
let player: HTMLAudioElement | undefined;

export function openDream(next: Dream): void {
  dream = next;
  editing = false;
  closePlayer();
  render();
  show("dream");
}

/** The server has news about this dream. Never touches a dream that is being edited. */
export function updateOpenDream(next: Dream): void {
  if (dream?.id !== next.id) return;
  dream = next;
  if (currentView() === "dream" && !editing) render();
}

function closePlayer(): void {
  if (player) URL.revokeObjectURL(player.src);
  player = undefined;
}

function close(): void {
  dream = undefined;
  closePlayer();
  show("journal");
}

const status = element("p", "status");
status.setAttribute("role", "status");

function render(): void {
  if (!dream) return;
  status.textContent = "";
  $("dream").replaceChildren(...(editing ? renderEditor(dream) : renderReader(dream)));
}

// ---- Reading ----

function renderReader(dream: Dream): HTMLElement[] {
  const details = [formatDate(dream.recordedAt), formatDuration(dream.durationMs), formatSize(dream.audioBytes)];
  const parts = [
    element("header", "", "", [button("‹ Dreams", "quiet", close), button("Edit", "quiet", startEditing)]),
    element("p", "when", details.join(" · ")),
    element("h1", "", headline(dream)),
  ];
  if (dream.transcript) parts.push(element("p", "transcript", dream.transcript));
  for (const { heading, kinds } of GROUPS) {
    const labels = dream.labels.filter(({ kind }) => kinds.includes(kind));
    if (labels.length) {
      parts.push(element("section", "", "", [element("h2", "", heading), element("div", "chips", "", labels.map(chipFor))]));
    }
  }

  const actions = element("div", "actions");
  if (player) parts.push(player);
  else actions.append(button("Listen", "quiet", (node) => void listen(dream, node)));
  const noWords = dream.status === "transcribed" && !dream.transcript;
  if (dream.error || dream.status === "failed" || noWords) {
    if (dream.error) parts.push(element("p", "note", `${dream.transcript ? "No title and tags" : "No text"} yet: ${dream.error}`));
    actions.append(button("Try again", "quiet", () => void carryOn(dream.id)));
  }
  actions.append(button("Delete", "quiet", (node) => confirmDelete(dream, node)));
  parts.push(actions, status);
  return parts;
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

/** The first tap asks, the second one deletes. */
function confirmDelete(dream: Dream, node: HTMLButtonElement): void {
  node.textContent = "Tap again to delete for good";
  node.classList.add("danger");
  const reset = setTimeout(() => node.isConnected && render(), 4000);
  node.onclick = async () => {
    clearTimeout(reset);
    node.disabled = true;
    try {
      await api.deleteDream(dream.id);
      replaceDream(dream.id);
      close();
    } catch (error) {
      render();
      status.textContent = messageOf(error);
    }
  };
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
  text.value = dream.transcript ?? "";
  text.rows = 10;

  const labels = new Map(dream.labels.map((label) => [labelKey(label), label]));
  const groups = GROUPS.map((group) => labelEditor(group, labels));

  const save = button("Save", "primary", async () => {
    for (const { takeInput } of groups) takeInput();
    save.disabled = true;
    try {
      const edit = { title: title.value, transcript: text.value, labels: [...labels.values()] };
      const saved = await api.editDream(dream.id, edit);
      editing = false;
      replaceDream(dream.id, saved);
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
      const chip = button(name, "chip small", () => {
        if (!labels.delete(key)) labels.set(key, { kind, name });
        chip.setAttribute("aria-pressed", String(labels.has(key)));
      });
      chip.setAttribute("aria-pressed", String(labels.has(key)));
      chips.append(chip);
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
