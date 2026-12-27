// The real server with a stand-in for Workers AI, which can't run offline.
import worker from "../src/worker/index";

interface Input {
  audio: string;
  messages: { content: string }[];
  response_format?: object;
  input: string[];
  dimensions: number;
  prompt: string;
}

const calls = { whisper: 0, gemma: 0, vectors: 0 };

/** Four colored squares. */
const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGMQMcqzydvHwCVi1LPlNQAZqQSYBj+kdgAAAABJRU5ErkJggg==";

/** Texts with the same words get similar vectors. */
function vectorOf(text: string, dimensions: number): number[] {
  const vector = Array.from({ length: dimensions }, () => 0.01);
  for (const word of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    const place = [...word].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % dimensions, 7);
    vector[place]! += place % 2 ? 1 : -1;
  }
  return vector;
}

const AI = {
  async run(model: string, input: Input) {
    // The first dream goes wrong in each step, so the tests cover a failure and the retry after it.
    if (model.includes("whisper")) {
      const bytes = atob(input.audio).length;
      if (++calls.whisper === 1) throw new Error("3040: Capacity temporarily exceeded, please try again.");
      return { text: ` I was flying over the sea with Anna. (${bytes} bytes) `, transcription_info: { language: "en" } };
    }
    if (model.includes("embedding")) {
      calls.vectors += input.input.length;
      return { data: input.input.map((text) => ({ embedding: vectorOf(text, input.dimensions) })) };
    }
    if (model.includes("flux")) {
      if (input.prompt.includes("unpaintable")) throw new Error("3030: The prompt was refused.");
      return { image: PICTURE };
    }
    if (input.messages[0]!.content.includes("to a painter")) {
      const scene = `A pig flies a plane: ${input.messages[1]!.content}`;
      return { choices: [{ message: { role: "assistant", content: JSON.stringify({ scene }) } }] };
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

// ---- A stand-in for Apple's push service. It checks the signature, like the real one. ----

const pushes: { path: string; claims: object; headers: object; bytes: number }[] = [];
let busy = true;
const realFetch = globalThis.fetch;

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.hostname !== "web.push.apple.com") return realFetch(request);
  if (url.pathname === "/gone") return Response.json({ reason: "Unregistered" }, { status: 410 });
  if (url.pathname === "/refused") return Response.json({ reason: "BadJwtToken" }, { status: 403 });
  if (url.pathname === "/busy" && busy) return (busy = false), new Response(null, { status: 503 });

  const [, header, claims, signature, key] =
    request.headers.get("authorization")?.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/) ?? [];
  const bytes = (text = "") => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  const publicKey = await crypto.subtle.importKey("raw", bytes(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${header}.${claims}`);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, bytes(signature), signed))) {
    return Response.json({ reason: "BadJwtToken" }, { status: 403 });
  }
  pushes.push({
    path: url.pathname,
    claims: JSON.parse(new TextDecoder().decode(bytes(claims))),
    headers: Object.fromEntries(request.headers),
    bytes: (await request.arrayBuffer()).byteLength,
  });
  return new Response(null, { status: 201 });
};

export default {
  fetch: (request, env, ctx) => {
    if (request.url.endsWith("/api/test-pushes")) return Response.json(pushes.splice(0));
    return worker.fetch(request, { ...env, AI } as unknown as Env, ctx);
  },
  scheduled: (controller, env) => worker.scheduled(controller, env),
} satisfies ExportedHandler<Env>;
