import { labelKey, MIN_RECAP_DREAMS, type Label, type LabelKind, type PatternDream, type Recap } from "../shared";
import * as api from "./api";
import { $, button, element, messageOf } from "./dom";
import { openDream } from "./dream";
import {
  countPerStep, insights, MIN_INSIGHT_DREAMS, month as monthOf, PERIODS, recurring, startOfMonth, stepsOf, type Period,
} from "./insights";
import { filterBy } from "./journal";
import { currentView, onShow, show } from "./views";

const GROUPS: { heading: string; kinds: LabelKind[] }[] = [
  { heading: "People", kinds: ["person"] },
  { heading: "Places", kinds: ["place"] },
  { heading: "Feelings", kinds: ["feeling"] },
  { heading: "Themes and things", kinds: ["theme", "object", "event"] },
];
const ROWS_PER_GROUP = 5;
/** On the first days of a month, the one that just ended is more interesting. */
const LOOK_BACK_DAYS = 5;

let dreams: PatternDream[] = [];
let firstAt: number | undefined;
let request = 0;
let recaps = new Map<string, Recap>();
let period: Period = PERIODS[1];
let shownMonth: number | undefined;
let drawn = "";
const writing = new Set<string>(); // months whose recap is being written
const failed = new Map<string, string>(); // and why it didn't work

const status = $("patterns-status");

async function refresh(): Promise<void> {
  const number = ++request;
  if (!dreams.length) {
    status.textContent = "Loading…";
    $("patterns-content").replaceChildren();
    drawn = "";
  }
  try {
    const data = await api.readPatterns(startOfMonth(Date.now(), -11));
    if (number !== request) return; // something newer is already here, or on its way
    firstAt = data.firstAt ?? undefined;
    const labels = new Map(data.labels.map(({ id, kind, name }) => [id, { kind, name }]));
    dreams = data.dreams.map((dream) => ({
      ...dream,
      labels: dream.labels.flatMap((id) => labels.get(id) ?? []),
    }));
    recaps = new Map(data.recaps.map((recap) => [recap.month, recap]));
    status.textContent = dreams.length ? "" : "Patterns appear here once you have saved some dreams.";
  } catch (error) {
    if (number !== request) return;
    if (error instanceof api.ApiError && error.status === 401) {
      if (currentView() === "patterns") show("login");
      return;
    }
    status.textContent = messageOf(error);
    if (!dreams.length) return offerAgain();
  }
  try {
    render();
  } catch (error) {
    drawn = "";
    console.error("Drawing the patterns failed", error);
    status.textContent = `The patterns can’t be shown: ${messageOf(error)}`;
    offerAgain();
  }
}

function offerAgain(): void {
  $("patterns-content").replaceChildren(button("Try again", "secondary", () => void refresh()));
}

window.addEventListener("online", () => {
  if (currentView() === "patterns") void refresh();
});
onShow("patterns", () => void refresh());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentView() === "patterns") void refresh();
});

/** After everything has been deleted. */
export function clearPatterns(): void {
  request++;
  dreams = [];
  recaps.clear();
  failed.clear();
  status.textContent = "";
  render();
  shownMonth = undefined;
}

function render(): void {
  const now = Date.now();
  shownMonth ??= defaultMonth(now);
  // Only redrawn when something changed, so that a tap never lands on a button that was just replaced.
  const state = JSON.stringify([dreams, [...recaps], period, shownMonth, [...writing], [...failed], new Date(now).toDateString()]);
  if (state === drawn) return;
  drawn = state;
  $("patterns-content").replaceChildren(
    ...(dreams.length ? [renderMonth(shownMonth, now), renderInsights(now), renderRecurring(now)] : []),
  );
}

// ---- Your dream month ----

function defaultMonth(now: number): number {
  const [current, previous] = [startOfMonth(now), startOfMonth(now, -1)];
  const has = (from: number) => dreams.some(({ recordedAt }) => startOfMonth(recordedAt) === from);
  return has(previous) && (new Date(now).getDate() <= LOOK_BACK_DAYS || !has(current)) ? previous : current;
}

function renderMonth(from: number, now: number): HTMLElement {
  const { days, dreams: inMonth, nights, remembered } = monthOf(dreams, from, now, firstAt);
  const name = new Date(from).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const turn = (label: string, spoken: string, to: number, possible: boolean) => {
    const node = button(label, "quiet", () => {
      shownMonth = to;
      render();
    });
    node.setAttribute("aria-label", spoken);
    node.disabled = !possible;
    return node;
  };

  const parts: HTMLElement[] = [
    element("header", "", "", [
      element("h2", "", name),
      element("div", "", "", [
        turn("‹", "Earlier month", startOfMonth(from, -1), startOfMonth(from) > startOfMonth(dreams[0]!.recordedAt)),
        turn("›", "Later month", startOfMonth(from, 1), from < startOfMonth(now)),
      ]),
    ]),
    element("p", "headline", inMonth.length ? `Dreams on ${remembered} of ${nights} ${nights === 1 ? "night" : "nights"}` : "No dreams this month"),
    renderCalendar(from, days),
  ];

  const facts = GROUPS.map(({ heading, kinds }) => {
    const top = recurring(inMonth).filter(({ label }) => kinds.includes(label.kind)).slice(0, 3);
    return top.length ? `${heading}: ${top.map(({ label, dreams }) => `${label.name} ${dreams.length}×`).join(", ")}` : "";
  });
  const lucid = inMonth.filter(({ lucid }) => lucid).length;
  if (lucid) facts.push(`Lucid: ${lucid}×`);
  const rated = inMonth.flatMap(({ vividness }) => vividness ?? []);
  if (rated.length) facts.push(`Vividness: ${(rated.reduce((a, b) => a + b, 0) / rated.length).toFixed(1)} of 5 on average`);
  for (const fact of facts.filter(Boolean)) parts.push(element("p", "note", fact));

  if (inMonth.length) parts.push(...renderRecap(from, now, inMonth));
  return element("section", "card", "", parts);
}

function renderCalendar(from: number, days: PatternDream[][]): HTMLElement {
  const firstWeekday = weekStart();
  const cells = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(2024, 0, 7 + firstWeekday + index); // January 7, 2024 was a Sunday
    return element("span", "weekday", day.toLocaleDateString(undefined, { weekday: "narrow" }));
  });
  for (let blank = 0; blank < (new Date(from).getDay() - firstWeekday + 7) % 7; blank++) cells.push(element("span"));
  days.forEach((onDay, index) => {
    const [dream] = onDay;
    if (!dream) return cells.push(element("span", "", `${index + 1}`));
    const cell = button(`${index + 1}`, "lit", () => void open(dream.id));
    const count = onDay.length === 1 ? "one dream" : `${onDay.length} dreams`;
    cell.setAttribute("aria-label", `Day ${index + 1}, ${count}: ${onDay.map(({ title }) => title ?? "Untitled").join(", ")}`);
    return cells.push(cell);
  });
  return element("div", "calendar", "", cells);
}

/** 0 is Sunday. */
function weekStart(): number {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
    getWeekInfo?(): { firstDay: number };
    weekInfo?: { firstDay: number };
  };
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
}

const monthKey = (from: number) => {
  const date = new Date(from);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

function renderRecap(from: number, now: number, inMonth: PatternDream[]): HTMLElement[] {
  const key = monthKey(from);
  const recap = recaps.get(key);
  const isOver = startOfMonth(from, 1) <= now;
  const withText = inMonth.filter(({ hasText }) => hasText).length;

  if (writing.has(key)) return [element("p", "note", "Writing your recap…")];
  const parts: HTMLElement[] = [];
  if (recap) {
    parts.push(element("p", "recap", recap.text));
    const strangest = dreams.find(({ id }) => id === recap.strangestId);
    if (strangest) {
      const card = button("", "open strangest", () => void open(strangest.id));
      card.append(
        element("span", "when", "Strangest dream"),
        element("span", "headline", strangest.title ?? "Untitled dream"),
        element("span", "note", recap.why),
      );
      parts.push(card);
    }
  }
  const problem = failed.get(key);
  if (problem) parts.push(element("p", "note", problem));
  if (withText < MIN_RECAP_DREAMS) {
    if (!recap) parts.push(element("p", "note", `With ${MIN_RECAP_DREAMS} dreams, the AI can write a recap of this month.`));
    return parts;
  }
  // Once a month is over, its recap writes itself the first time you look.
  if (isOver && !recap?.complete && !problem) {
    void writeRecap(from);
    return [element("p", "note", "Writing your recap…")];
  }
  parts.push(button(recap ? "Write it again" : isOver ? "Write my recap" : "Write my recap so far", "quiet", () => void writeRecap(from)));
  return parts;
}

async function writeRecap(from: number): Promise<void> {
  const key = monthKey(from);
  writing.add(key);
  failed.delete(key);
  // Not right away: this can be called while the page is being drawn.
  queueMicrotask(render);
  try {
    const recap = await api.writeRecap(key, from, startOfMonth(from, 1));
    request++; // an answer that is still on its way doesn't know this recap yet
    recaps.set(key, recap);
  } catch (error) {
    failed.set(key, messageOf(error));
  }
  writing.delete(key);
  render();
}

async function open(id: string): Promise<void> {
  try {
    openDream(await api.readDream(id), "patterns");
  } catch (error) {
    status.textContent = messageOf(error);
    scrollTo(0, 0);
  }
}

// ---- Connections ----

function renderInsights(now: number): HTMLElement {
  const found = insights(dreams, now);
  const missing = MIN_INSIGHT_DREAMS - dreams.length;
  const explanation = found.length
    ? "Only connections that are unlikely to be chance."
    : missing > 0
      ? `With ${missing} more ${missing === 1 ? "dream" : "dreams"}, the app starts looking for connections.`
      : "Nothing that couldn’t be chance so far. The app keeps looking with every dream.";
  return element("section", "", "", [
    element("h2", "", "You might not have noticed"),
    ...found.map(({ text, label }) =>
      label ? button(text, "insight", () => filterBy(label)) : element("p", "insight", text),
    ),
    element("p", "note", explanation),
  ]);
}

// ---- What keeps coming back ----

function renderRecurring(now: number): HTMLElement {
  const starts = stepsOf(period, now);
  const inPeriod = dreams.filter(({ recordedAt }) => recordedAt >= starts[0]!);
  const all = recurring(inPeriod);

  const choices = PERIODS.map((choice) => {
    const chip = button(choice.name, "chip small", () => {
      period = choice;
      render();
    });
    chip.setAttribute("aria-pressed", String(choice === period));
    return chip;
  });
  const groups = GROUPS.flatMap(({ heading, kinds }) => {
    const rows = all.filter(({ label }) => kinds.includes(label.kind)).slice(0, ROWS_PER_GROUP);
    return rows.length
      ? [element("h3", "", heading), ...rows.map(({ label, dreams }) => renderRow(label, countPerStep(dreams, starts), starts))]
      : [];
  });
  const explanation = groups.length
    ? `One box is one ${period.unit}, and today is on the right. The brighter, the more dreams.`
    : "Nothing came up more than once.";
  return element("section", "", "", [
    element("h2", "", "What keeps coming back"),
    element("div", "chips", "", choices),
    element("p", "note", explanation),
    ...groups,
  ]);
}

function renderRow(label: Label, counts: number[], starts: number[]): HTMLElement {
  const total = counts.reduce((a, b) => a + b, 0);
  const row = button("", "row", () => filterBy(label));
  const boxes = counts.map((count, index) => {
    const box = element("span", `level-${Math.min(count, 3)}`);
    box.title = `From ${new Date(starts[index]!).toLocaleDateString()}: ${count}`; // for a mouse
    return box;
  });
  const strip = element("span", "strip", "", boxes);
  row.append(element("span", "", label.name), element("span", "count", `${total}`), strip);
  row.setAttribute("aria-label", `${label.name}: ${total} dreams`);
  row.dataset.label = labelKey(label);
  return row;
}
