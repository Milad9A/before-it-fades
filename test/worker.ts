// The real server with a stand-in for Workers AI, which can't run offline.
import worker from "../src/worker/index";

let calls = 0;
const AI = {
  async run(model: string, input: { audio: string }) {
    calls++;
    const bytes = atob(input.audio).length;
    // The first call fails, so the tests cover a failed transcription and the retry after it.
    if (calls === 1) throw new Error("3040: Capacity temporarily exceeded, please try again.");
    return { text: ` I was flying over the sea. (${model}, ${bytes} bytes) `, transcription_info: { language: "en" } };
  },
};

export default {
  fetch: (request, env, ctx) => worker.fetch(request, { ...env, AI } as unknown as Env, ctx),
} satisfies ExportedHandler<Env>;
