import { FEELINGS, labelKey, WEIRD_THEMES, type Label, type LabelKind } from "../shared";
import { keepAnswers, knownLabels, setAsking } from "./answers";
import { $, button, element, toggleChip } from "./dom";
import { show } from "./views";

const QUESTIONS: { question: string; kind: LabelKind; choices: string[]; known: number }[] = [
  { question: "Who was there?", kind: "person", choices: ["Partner", "Family", "Friend", "Stranger"], known: 8 },
  {
    question: "Where were you?",
    kind: "place",
    choices: ["Home", "Childhood home", "School", "Work", "Outdoors", "Somewhere unknown"],
    known: 6,
  },
  { question: "How did it feel?", kind: "feeling", choices: FEELINGS, known: 0 },
  { question: "Anything weird or recurring?", kind: "theme", choices: WEIRD_THEMES, known: 4 },
];

/** Shows the quick questions. Resolves when they are answered or skipped. */
export function ask(id: string): Promise<void> {
  const chosen = new Map<string, Label>();
  let lucid = false;
  const known = knownLabels();
  setAsking(id);

  return new Promise((resolve) => {
    const done = button("Skip", "primary", () => {
      setAsking(undefined);
      resolve();
    });
    /** A chip that remembers its answer on the phone right away. The change returns whether it is now on. */
    const answerChip = (name: string, change: () => boolean) =>
      toggleChip(name, "chip", false, () => {
        const on = change();
        done.textContent = chosen.size || lucid ? "Done" : "Skip";
        keepAnswers(id, { labels: [...chosen.values()], lucid });
        return on;
      });

    const sections = QUESTIONS.map(({ question, kind, choices, known: most }) => {
      const familiar = known.filter((label) => label.kind === kind).slice(0, most);
      const options = new Map(
        [...familiar, ...choices.map((name): Label => ({ kind, name }))].map((label) => [labelKey(label), label]),
      );
      const chips = [...options].map(([key, label]) =>
        answerChip(label.name, () => {
          if (!chosen.delete(key)) chosen.set(key, label);
          return chosen.has(key);
        }),
      );
      if (kind === "theme") chips.push(answerChip("I knew I was dreaming", () => (lucid = !lucid)));
      return element("section", "", "", [element("h2", "", question), element("div", "chips", "", chips)]);
    });

    $("questions").replaceChildren(...sections);
    $("prompts-done").replaceChildren(done);
    show("prompts");
  });
}
