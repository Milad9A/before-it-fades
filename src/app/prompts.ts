import { FEELINGS, labelKey, WEIRD_THEMES, type Label, type LabelKind } from "../shared";
import { keepAnswers, knownLabels, setAsking } from "./answers";
import { $, button, element } from "./dom";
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
  const known = knownLabels();
  setAsking(id);

  return new Promise((resolve) => {
    const done = button("Skip", "primary", () => {
      setAsking(undefined);
      resolve();
    });

    const sections = QUESTIONS.map(({ question, kind, choices, known: most }) => {
      const familiar = known.filter((label) => label.kind === kind).slice(0, most);
      const options = new Map(
        [...familiar, ...choices.map((name): Label => ({ kind, name }))].map((label) => [labelKey(label), label]),
      );
      const chips = [...options].map(([key, label]) => {
        const chip = button(label.name, "chip", () => {
          if (!chosen.delete(key)) chosen.set(key, label);
          chip.setAttribute("aria-pressed", String(chosen.has(key)));
          done.textContent = chosen.size ? "Done" : "Skip";
          keepAnswers(id, [...chosen.values()]);
        });
        chip.setAttribute("aria-pressed", "false");
        return chip;
      });
      return element("section", "", "", [element("h2", "", question), element("div", "chips", "", chips)]);
    });

    $("questions").replaceChildren(...sections);
    $("prompts-done").replaceChildren(done);
    show("prompts");
  });
}
