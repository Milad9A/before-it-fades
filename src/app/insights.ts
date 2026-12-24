// Finds the patterns in a list of dreams. Only counting, no screen and no server, so it can be tested by itself.

import { labelKey, type Label, type PatternDream } from "../shared";

const DAY = 86_400_000;

// ---- Nights. A dream belongs to the day it was recorded on, in the phone's time zone. ----

export const startOfDay = (time: number, days = 0) => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
};
/** The start of a month, counted from the one that `time` is in. */
export const startOfMonth = (time: number, months = 0) => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth() + months, 1).getTime();
};
const daysBetween = (from: number, to: number) => Math.round((startOfDay(to) - startOfDay(from)) / DAY);

// ---- What keeps coming back ----

export interface Recurring {
  label: Label;
  dreams: PatternDream[];
}

/** Everything that is in at least two dreams, the most frequent first. */
export function recurring(dreams: PatternDream[]): Recurring[] {
  const found = new Map<string, Recurring>();
  for (const dream of dreams) {
    for (const label of dream.labels) {
      const entry = found.get(labelKey(label)) ?? { label, dreams: [] };
      entry.dreams.push(dream);
      found.set(labelKey(label), entry);
    }
  }
  return [...found.values()]
    .filter(({ dreams }) => dreams.length >= 2)
    .sort((a, b) => b.dreams.length - a.dreams.length || a.label.name.localeCompare(b.label.name));
}

export const PERIODS = [
  { name: "30 days", unit: "day", steps: 30 },
  { name: "3 months", unit: "week", steps: 13 },
  { name: "12 months", unit: "month", steps: 12 },
] as const;
export type Period = (typeof PERIODS)[number];

/** Where each step of a period starts, and after the last one, where the period ends. */
export function stepsOf({ unit, steps }: Period, now: number): number[] {
  return Array.from({ length: steps + 1 }, (_, index) => {
    const back = steps - index;
    if (unit === "month") return startOfMonth(now, 1 - back);
    return startOfDay(now, 1 - back * (unit === "week" ? 7 : 1));
  });
}

export const countPerStep = (dreams: PatternDream[], starts: number[]) =>
  starts.slice(0, -1).map(
    (start, index) => dreams.filter(({ recordedAt }) => recordedAt >= start && recordedAt < starts[index + 1]!).length,
  );

// ---- One month ----

export interface Month {
  dreams: PatternDream[];
  /** The dreams of every day, the first of the month first. */
  days: PatternDream[][];
  /** Nights so far: not the ones to come, and not the ones before your very first dream. */
  nights: number;
  remembered: number;
}

export function month(dreams: PatternDream[], from: number, now: number, firstAt = dreams[0]?.recordedAt ?? now): Month {
  const to = startOfMonth(from, 1);
  const inMonth = dreams.filter(({ recordedAt }) => recordedAt >= from && recordedAt < to);
  const days = Array.from({ length: daysBetween(from, to) }, (): PatternDream[] => []);
  for (const dream of inMonth) days[daysBetween(from, dream.recordedAt)]!.push(dream);
  const first = Math.max(from, startOfDay(firstAt));
  const last = Math.min(to, startOfDay(now, 1));
  return {
    dreams: inMonth,
    days,
    nights: Math.max(0, daysBetween(first, last)),
    remembered: days.filter((day) => day.length > 0).length,
  };
}

// ---- Connections that are unlikely to be chance ----

export interface Insight {
  text: string;
  /** Shows the dreams that it is about. */
  label?: Label;
}

export const MIN_INSIGHT_DREAMS = 10;
const MOST_INSIGHTS = 4;
/** How likely it may be, all comparisons together, that something is only chance. */
const CHANCE = 0.1;

export function insights(dreams: PatternDream[], now: number): Insight[] {
  if (dreams.length < MIN_INSIGHT_DREAMS) return [];
  const features = [
    ...recurring(dreams).map(({ label, dreams }) => ({ ...wording(label), label, ids: idsOf(dreams) })),
    { with: "lucid dreams", were: "were lucid", name: "", label: undefined, ids: idsOf(dreams.filter(({ lucid }) => lucid)) },
  ].filter(({ ids }) => ids.size >= 3);

  const found: (Insight & { chance: number })[] = [];
  let comparisons = 0;

  // Two things that keep appearing together.
  features.forEach((a, index) => {
    for (const b of features.slice(index + 1)) {
      comparisons++;
      const [rare, common] = a.ids.size <= b.ids.size ? [a, b] : [b, a];
      const both = [...rare.ids].filter((id) => common.ids.has(id)).length;
      if (both < 3 || both / rare.ids.size < 0.6) continue;
      const total = rare.ids.size;
      found.push({
        text: `${both === total ? `All ${total} of your` : `${both} of your ${total}`} ${rare.with} ${common.were}.`,
        label: rare.label ?? common.label,
        chance: chanceOf(dreams.length, common.ids.size, total, both),
      });
    }
  });

  // Something that is new, or comes up much more than before.
  const recent = idsOf(dreams.filter(({ recordedAt }) => recordedAt >= startOfDay(now, -29)));
  const before = dreams.length - recent.size;
  if (before >= 5) {
    for (const { name, label, ids } of features) {
      if (!label) continue;
      comparisons++;
      const lately = [...ids].filter((id) => recent.has(id)).length;
      const earlier = ids.size - lately;
      if (lately < 3) continue;
      found.push({
        text: earlier === 0
          ? `${name} is new: in ${lately} of your ${recent.size} dreams from the last 30 days, and in none of the ${before} before.`
          : `${name} comes up more: in ${lately} of your ${recent.size} dreams from the last 30 days, but only in ${earlier} of the ${before} before.`,
        label,
        chance: chanceOf(dreams.length, ids.size, recent.size, lately),
      });
    }
  }

  // Weekends against weekdays.
  const nights = { weekend: 0, week: 0 };
  const remembered = { weekend: 0, week: 0 };
  const dreamDays = new Set(dreams.map(({ recordedAt }) => startOfDay(recordedAt)));
  for (let day = startOfDay(dreams[0]!.recordedAt); day <= now; day = startOfDay(day, 1)) {
    const part = [0, 6].includes(new Date(day).getDay()) ? "weekend" : "week";
    nights[part]++;
    if (dreamDays.has(day)) remembered[part]++;
  }
  if (nights.weekend >= 4) {
    comparisons += 2; // either of the two could have been the better one
    const more = remembered.weekend / nights.weekend > remembered.week / nights.week ? "weekend" : "week";
    const less = more === "weekend" ? "week" : "weekend";
    const names = { weekend: "weekend mornings", week: "weekday mornings" };
    found.push({
      text: `You remember more on ${names[more]}: a dream on ${remembered[more]} of ${nights[more]}, against ${remembered[less]} of ${nights[less]} ${names[less]}.`,
      chance: chanceOf(nights.weekend + nights.week, dreamDays.size, nights[more], remembered[more]),
    });
  }

  // The more that is compared, the more likely that something stands out by chance. So the bar goes up with it.
  return found
    .filter(({ chance }) => chance <= CHANCE / comparisons)
    .sort((a, b) => a.chance - b.chance)
    .slice(0, MOST_INSIGHTS)
    .map(({ text, label }) => ({ text, ...(label && { label }) }));
}

const idsOf = (dreams: PatternDream[]) => new Set(dreams.map(({ id }) => id));

/** How to put a label into a sentence: "3 of your 4 [with] [were]." */
function wording({ kind, name }: Label): { with: string; were: string; name: string } {
  const lower = name.charAt(0).toLocaleLowerCase() + name.slice(1);
  switch (kind) {
    case "person":
      return { with: `dreams with ${name}`, were: `had ${name} in them`, name };
    case "place":
      return { with: `dreams set in “${name}”`, were: `were set in “${name}”`, name: `“${name}”` };
    case "feeling":
      return { with: `dreams where you felt ${lower}`, were: `made you feel ${lower}`, name: `Feeling ${lower}` };
    case "theme":
      if (name === "Recurring") return { with: "recurring dreams", were: "were recurring ones", name: "A recurring dream" };
      return { with: `dreams about “${lower}”`, were: `were about “${lower}”`, name: `“${name}”` };
    default:
      return { with: `dreams with “${lower}”`, were: `had “${lower}” in them`, name: `“${name}”` };
  }
}

/**
 * How likely it is to see at least `seen` by chance, when `drawn` dreams are taken out of `total`,
 * of which `marked` have something special (the hypergeometric distribution).
 */
export function chanceOf(total: number, marked: number, drawn: number, seen: number): number {
  let sum = 0;
  for (let k = seen; k <= Math.min(marked, drawn); k++) {
    if (drawn - k > total - marked) continue;
    sum += Math.exp(logChoose(marked, k) + logChoose(total - marked, drawn - k) - logChoose(total, drawn));
  }
  return Math.min(1, sum);
}

function logChoose(n: number, k: number): number {
  let sum = 0;
  for (let i = 1; i <= k; i++) sum += Math.log((n - k + i) / i);
  return sum;
}
