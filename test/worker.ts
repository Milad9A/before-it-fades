// The real server with a stand-in for Workers AI, which can't run offline.
import worker from "../src/worker/index";

const calls = { whisper: 0, gemma: 0 };

const AI = {
  async run(model: string, input: { audio: string; messages: { content: string }[]; response_format?: object }) {
    // The first dream goes wrong in each step, so the tests cover a failure and the retry after it.
    if (model.includes("whisper")) {
      const bytes = atob(input.audio).length;
      if (++calls.whisper === 1) throw new Error("3040: Capacity temporarily exceeded, please try again.");
      return { text: ` I was flying over the sea with Anna. (${bytes} bytes) `, transcription_info: { language: "en" } };
    }
    if (input.messages[0]!.content.includes("monthly recap")) return recap(input.messages[1]!.content);
    const answer = {
      title: "Over the Sea",
      people: ["anna"],
      places: ["The  sea"],
      feelings: ["Happy", "Hungry"],
      themes: ["Flying"],
      objects: ["Boat", 7],
      events: "none",
    };
    // Later on, the model first refuses the schema, and then accepts it.
    if (++calls.gemma <= 4 && input.response_format) throw new Error("5025: This model doesn't support JSON Schema.");
    const content = calls.gemma === 2 ? "Sorry, I can’t do that." : "```json\n" + JSON.stringify(answer) + "\n```";
    return { choices: [{ message: { role: "assistant", content } }] };
  },
};

/** Says how many dreams it was given, so the tests can check that. A dream with this word in it makes it fail. */
function recap(message: string) {
  const dreams = message.split("\n\n");
  if (message.includes("unspeakable")) throw new Error("3036: you have used up your daily free allocation of 10,000 neurons");
  const strangest = dreams.findIndex((dream) => dream.includes("strange")) + 1 || 99;
  const answer = { recap: `You told ${dreams.length} dreams\nand kept flying.`, strangest, why: "A pig was the pilot." };
  return { choices: [{ message: { role: "assistant", content: JSON.stringify(answer) } }] };
}

export default {
  fetch: (request, env, ctx) => worker.fetch(request, { ...env, AI } as unknown as Env, ctx),
} satisfies ExportedHandler<Env>;
