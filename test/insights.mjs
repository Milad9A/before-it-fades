// The counting behind the patterns, without a server or a browser. The dreams are made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

process.env.TZ = "Europe/Berlin"; // has a 23-hour and a 25-hour day
const { outputFiles } = await build({ entryPoints: ["src/app/insights.ts"], bundle: true, format: "esm", write: false });
const app = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const at = (text) => new Date(text).getTime();
const label = (kind, name) => ({ kind, name });
const dream = (when, labels = [], more = {}) => ({
  id: crypto.randomUUID(), recordedAt: at(when), title: null, hasText: true, lucid: false, vividness: null, labels, ...more,
});
/** One dream every morning at 7, the last one today. */
const mornings = (count, now, describe) =>
  Array.from({ length: count }, (_, index) => {
    const day = new Date(app.startOfDay(now, index - count + 1) + 7.5 * 3_600_000);
    return dream(day, ...describe(index));
  });
const NOW = at("2026-12-24T12:00");

test("chances match the ones worked out by hand", () => {
  // Two marked cards of four, two drawn: both marked in 1 of 6 cases, at least one in 5 of 6.
  assert.ok(Math.abs(app.chanceOf(4, 2, 2, 2) - 1 / 6) < 1e-12);
  assert.ok(Math.abs(app.chanceOf(4, 2, 2, 1) - 5 / 6) < 1e-12);
  assert.equal(app.chanceOf(10, 3, 5, 0).toFixed(9), "1.000000000");
  assert.equal(app.chanceOf(5, 5, 3, 3).toFixed(9), "1.000000000");
});

test("a month counts nights, not dreams, and leaves out the ones to come", () => {
  const dreams = [dream("2026-12-10T07:00"), dream("2026-12-10T23:59"), dream("2026-12-24T00:01")];
  const month = app.month(dreams, at("2026-12-01T00:00"), NOW);
  assert.deepEqual([month.days.length, month.nights, month.remembered, month.dreams.length], [31, 15, 2, 3]);
  assert.deepEqual([month.days[9].length, month.days[23].length], [2, 1]);
  assert.equal(app.month(dreams, at("2026-12-01T00:00"), NOW, at("2025-03-01")).nights, 24, "the journal began long before");
  assert.equal(app.month(dreams, at("2026-11-01T00:00"), NOW).nights, 0, "nothing was recorded yet");
});

test("months with a clock change have the right days", () => {
  for (const [first, days, change] of [["2026-03-01T00:00", 31, "2026-03-29"], ["2026-10-01T00:00", 31, "2026-10-25"]]) {
    const dreams = [dream(`${change}T00:30`), dream(`${change}T23:30`), dream(`${first.slice(0, 8)}31T23:59`)];
    const month = app.month(dreams, at(first), NOW, at("2026-01-01"));
    assert.deepEqual([month.days.length, month.nights], [days, days]);
    assert.deepEqual([month.days[Number(change.slice(8)) - 1].length, month.days[30].length], [2, 1]);
  }
});

test("every period ends today and has equal steps", () => {
  const [days, weeks, months] = app.PERIODS.map((period) => app.stepsOf(period, NOW));
  assert.deepEqual([days.length, weeks.length, months.length], [31, 14, 13]);
  for (const steps of [days, weeks]) assert.equal(steps.at(-1), at("2026-12-25T00:00"));
  assert.deepEqual([days[0], weeks[0]], [at("2026-11-25T00:00"), at("2026-09-25T00:00")]);
  assert.deepEqual([months[0], months.at(-1)], [at("2026-01-01T00:00"), at("2027-01-01T00:00")]);
  const dreams = [dream("2026-11-24T23:59"), dream("2026-11-25T00:00"), dream("2026-12-24T11:00"), dream("2026-12-24T08:00")];
  const counts = app.countPerStep(dreams, days);
  assert.deepEqual([counts.length, counts[0], counts.at(-1), counts.reduce((a, b) => a + b)], [30, 1, 2, 3]);
});

test("only what comes back is recurring, whatever its case", () => {
  const dreams = [
    dream("2026-12-01T07:00", [label("person", "Anna"), label("place", "Anna")]),
    dream("2026-12-02T07:00", [label("person", "anna"), label("theme", "Flying")]),
  ];
  assert.deepEqual(app.recurring(dreams).map(({ label, dreams }) => [label.kind, label.name, dreams.length]), [["person", "Anna", 2]]);
});

test("real connections are found and put into words", () => {
  const dreams = mornings(40, NOW, (index) => [
    [
      ...(index % 5 === 0 ? [label("person", "Anna"), label("feeling", "Scared")] : []),
      ...(index >= 32 ? [label("theme", "Exams")] : []),
      ...(index % 3 === 0 ? [label("object", "Boat")] : []),
    ],
    { lucid: index % 5 === 0 },
  ]);
  const texts = app.insights(dreams, NOW).map(({ text }) => text);
  assert.ok(texts.includes("All 8 of your dreams with Anna made you feel scared."), texts.join("\n"));
  assert.ok(texts.some((text) => /lucid/.test(text)));
  assert.ok(!texts.some((text) => /boat/i.test(text)), "the boat has nothing to do with anything");
  assert.ok(texts.length <= 4);

  const recent = mornings(60, NOW, (index) => [index >= 45 ? [label("theme", "Exams")] : []]);
  assert.deepEqual(app.insights(recent, NOW).map(({ text }) => text), [
    "“Exams” is new: in 15 of your 30 dreams from the last 30 days, and in none of the 30 before.",
  ]);
});

test("better mornings are noticed", () => {
  const weekends = mornings(70, NOW, () => []).filter(({ recordedAt }) => [0, 6].includes(new Date(recordedAt).getDay()));
  const [insight] = app.insights(weekends, NOW);
  assert.match(insight.text, /^You remember more on weekend mornings: a dream on 20 of 20, against 0 of \d+ weekday mornings\.$/);
  assert.equal(insight.label, undefined);
});

test("pure chance is hardly ever called a connection", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const all = ["Anna", "Ben", "Cleo", "Dan"].map((name) => label("person", name))
    .concat(["Flying", "Falling", "Exams", "Water"].map((name) => label("theme", name)), label("feeling", "Happy"), label("feeling", "Sad"));
  const journals = 300;
  let wrong = 0;
  for (let journal = 0; journal < journals; journal++) {
    const dreams = mornings(60, NOW, () => [all.filter(() => random() < 0.2), { lucid: random() < 0.1 }]).filter(() => random() < 0.7);
    if (app.insights(dreams, NOW).length > 0) wrong++;
  }
  assert.ok(wrong / journals <= 0.1, `${wrong} of ${journals} journals without any pattern got one`);
  console.log(`${wrong} of ${journals} random journals got a connection`);
});

test("a big journal is still quick", () => {
  const names = Array.from({ length: 120 }, (_, index) => label("person", `Person ${index}`));
  const dreams = mornings(365, NOW, (index) => [names.filter((_, person) => (index * 7 + person * 13) % 17 === 0)]);
  const start = performance.now();
  app.insights(dreams, NOW);
  const took = performance.now() - start;
  console.log(`${Math.round(took)} ms`);
  assert.ok(took < 1500, `${took} ms`);
});

test("too few dreams, no conclusions", () => {
  assert.deepEqual(app.insights(mornings(9, NOW, () => [[label("person", "Anna")], { lucid: true }]), NOW), []);
  assert.deepEqual(app.insights([], NOW), []);
});
