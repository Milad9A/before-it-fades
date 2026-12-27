// Made-up dreams to try the app with, above all the patterns. They are marked, so they can be removed again.

import type { Label, LabelKind } from "../shared";
import { HttpError, readJson } from "./http";
import { removeUnusedLabels } from "./labels";
import { eraseMedia, readStorage } from "./recordings";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;

/** Oldest first: title, text, labels, how vivid, and whether it was lucid. */
type Example = [title: string, text: string, labels: string, vividness: number, lucid?: true];

const SEA = "place Sea, feeling Happy";
const EXAM = "place Old school, theme Exams, feeling Anxious";
const GARDEN = "person Grandpa, place Garden, feeling Calm";
const CHASE = "place Forest, theme Being chased, feeling Scared";
const TRAIN = "place Station, object Train, feeling Excited";

const EXAMPLES: Example[] = [
  ["The Glass Boat", "Anna and I rowed over the sea in a boat made of glass. Below us people were having dinner and waved.", `person Anna, ${SEA}, object Boat`, 4],
  ["Exam in the Wrong Language", "I was back in my old school. The exam was written in a language made of small drawings of chairs.", EXAM, 3],
  ["Tomatoes That Hum", "Grandpa showed me his tomatoes. If you held one to your ear, it hummed the song he always whistled.", `${GARDEN}, theme Music`, 4],
  ["Above the Rooftops", "I took one big step and didn’t come down again. I flew over the rooftops, slowly, like swimming.", "theme Flying, feeling Happy", 5, true],
  ["The Polite Bear", "Something ran after me in the forest. When it caught me it was a bear who wanted to give me my umbrella back.", `${CHASE}, object Bear`, 4],
  ["A Lift Without Buttons", "The lift had no buttons, only a fish tank. The fish decided where we went.", "place Lift, object Fish, feeling Confused", 2],
  ["Swimming with Lanterns", "Anna had brought lanterns that burn under water. We swam out until the whole sea was lit.", `person Anna, ${SEA}, theme Swimming`, 5],
  ["The Missing Pencil", "Everybody was already writing. I only had a carrot, and the teacher said that carrots don’t count.", `${EXAM}, person Old teacher`, 3],
  ["Low Over the River", "I flew so low over a river that my fingers touched the water. I knew that I was dreaming and laughed out loud.", "theme Flying, place River, feeling Happy", 5, true],
  ["Snow in the Greenhouse", "It snowed inside the greenhouse, but the snow was warm. Grandpa said it does that every year.", `${GARDEN}, theme Snow`, 3],
  ["The Borrowed House", "I lived in a house that belonged to somebody else, and hid whenever the phone rang.", "place Strange house, feeling Anxious", 2],
  ["The Whale’s Post Office", "A whale ran a post office at the bottom of the sea. Anna wanted to send a letter to last year.", `person Anna, ${SEA}, object Letter`, 4],
  ["Footsteps in the Leaves", "I heard steps in the forest that stopped whenever I stopped. My shoes got heavier with every tree.", CHASE, 4],
  ["Two Hours Late", "I ran through the old school and couldn’t find the room. All the doors led to the gym.", `${EXAM}, theme Being late`, 3],
  ["The Teeth in My Pocket", "My teeth fell out one by one, and I put them in my pocket so that nobody would notice.", "feeling Scared, object Teeth", 3],
  ["Flying to the Bakery", "I flew to the bakery because the bus was late. Nobody found it strange, but I had to pay for two seats.", "theme Flying, place Bakery, feeling Happy", 3],
  ["A Bench for Clouds", "Grandpa had built a bench for tired clouds. One of them was sitting on it, quite small.", GARDEN, 4],
  ["Sandcastle with a Doorbell", "We built a sandcastle and somebody rang the doorbell from inside. Anna said we should let them sleep.", `person Anna, ${SEA}`, 4],
  ["The Choir of Fridges", "All the fridges in the shop were singing, and I was the only one who knew that it was a warning.", "place Supermarket, theme Music, feeling Confused", 2],
  ["The Exam About My Life", "The questions were about my own life and I didn’t know the answers. What colour was your third Tuesday?", EXAM, 4],
  ["Wolves with Name Tags", "Wolves chased me through the forest. They wore name tags, and I tried to read them while running.", `${CHASE}, object Wolf`, 5],
  ["Looping", "I flew a loop because I knew that nothing could happen to me. The moon was as big as a house.", "theme Flying, object Moon, feeling Excited", 5, true],
  ["The Cat’s Interview", "My cat had a job interview, and I had to translate. She asked about the holidays first.", "object Cat, feeling Happy, place Office", 3],
  ["Low Tide", "The sea had gone out so far that Anna and I could walk to the lighthouse. Inside there was only a chair.", `person Anna, ${SEA}, place Lighthouse`, 4],
  ["Seeds for Next Year", "Grandpa gave me a paper bag of seeds and said that they were for next year. The bag was very light.", GARDEN, 5],
  ["The Oral Exam", "The old teacher asked me to sing the periodic table. I got as far as helium.", `${EXAM}, person Old teacher, theme Music`, 3],
  ["The Staircase Upstairs", "Behind the wardrobe there was a staircase that led to a floor our house doesn’t have.", "place Strange house, feeling Excited", 4],
  ["Over the Motorway", "I flew above the motorway and could hear what every driver was thinking. Most thought about lunch.", "theme Flying, place Motorway, feeling Happy", 4],
  ["The Torch Went Out", "I hid behind a tree in the forest and my torch went out. Then all the other torches went on.", CHASE, 4],
  ["The Orchestra Under Water", "An orchestra played on the sea floor. Anna conducted with a spoon, and the notes rose up as bubbles.", `person Anna, ${SEA}, theme Music`, 5],
  ["Ladder to the Apples", "The ladder in the garden got longer while I climbed. Grandpa said the best apples are always today’s.", `${GARDEN}, object Apples`, 4],
  ["No Paper Left", "The exam had started and there was no paper left. I wrote on my sleeves, then on the table.", EXAM, 3],
  ["The Museum of Lost Gloves", "There was a museum for lost gloves. I found one that I had lost as a child, and it still fitted.", "place Museum, feeling Calm", 3],
  ["Flying Lessons", "I taught other people how to fly. You have to breathe in and then forget to breathe out.", "theme Flying, feeling Happy, event Lesson", 5, true],
  ["The Wedding on the Jetty", "Anna’s wedding was on a jetty and everybody wore rubber boots. The cake floated away, and we clapped.", `person Anna, ${SEA}, event Wedding`, 5],
  ["The Quiet Harvest", "We picked beans and didn’t say a word. Grandpa’s radio was playing the weather from my childhood.", GARDEN, 4],
  ["The Forest Has a Door", "I ran from something without a face, and in the middle of the forest there was a door. I had the key.", CHASE, 5],
  ["The Exam Is a Cake", "The teacher put a cake on my desk and said, solve it. Everybody else had already finished theirs.", EXAM, 4],
  ["Higher Than Birds", "I flew higher than the birds, where it is completely quiet. I noticed that it was a dream and stayed.", "theme Flying, feeling Calm", 5, true],
  ["The Wrong Birthday", "Everybody sang for me, but it was the birthday of somebody with the same coat.", "event Birthday, feeling Confused", 2],
  ["Platform Nine and a Bit", "At the station all trains went to yesterday. I bought a ticket and the man said, single or return?", TRAIN, 4],
  ["The Night Train", "The train left without shoes, so all of us had to put our own under the wheels. It was very quiet.", TRAIN, 5],
  ["A Message in the Foam", "The sea wrote something in the sand. Anna could read it, but she only smiled.", `person Anna, ${SEA}`, 4],
  ["The Sleeping Car", "In the sleeping car every bed had a window to a different season. I took the one with autumn.", TRAIN, 5],
  ["Missed Connection", "I ran along the platform with a suitcase full of soup. The train waited for me and rang politely.", `${TRAIN}, theme Being late`, 3],
  ["The Conductor Knows My Name", "The conductor knew my name and asked about dreams I haven’t had yet. The station had no exit.", TRAIN, 5],
  ["Flying Next to the Train", "I flew alongside a train and waved at myself through the window.", `${TRAIN}, theme Flying`, 5, true],
  ["The Last Stop", "The last stop was my grandparents’ garden. The train stood between the beans, and nobody was in a hurry.", `${TRAIN}, place Garden`, 5],
];

/** More often on weekends, when there is time to remember. */
function mornings(now: number, offset: number): number[] {
  const today = Math.floor((now - offset * MINUTE) / DAY);
  const found: number[] = [];
  for (let back = 1; found.length < EXAMPLES.length; back++) {
    const weekday = (today - back + 4) % 7; // January 1, 1970 was a Thursday
    const remembered = weekday === 0 || weekday === 6 ? back % 11 !== 0 : back % 9 === 4;
    if (remembered) found.push((today - back) * DAY + (400 + ((back * 37) % 140)) * MINUTE + offset * MINUTE);
  }
  return found.reverse();
}

function readLabelList(list: string): Label[] {
  return list.split(", ").map((label) => {
    const space = label.indexOf(" ");
    return { kind: label.slice(0, space) as LabelKind, name: label.slice(space + 1) };
  });
}

/** The phone says how many minutes its clock is behind UTC, so that the dreams are told in the morning. */
export async function addExamples(request: Request, env: Env, account: number): Promise<Response> {
  const { offset } = await readJson<{ offset: number }>(request);
  if (typeof offset !== "number" || !Number.isInteger(offset) || Math.abs(offset) > 900) throw new HttpError(400, "This time zone isn’t known.");
  if ((await exampleIds(env, account)).length) return readStorage(env, account);

  const times = mornings(Date.now(), offset);
  const examples = EXAMPLES.map(([title, text, labels, vividness, lucid], index) => ({
    id: crypto.randomUUID(), at: times[index], title, text, labels: readLabelList(labels), vividness, lucid: lucid ? 1 : 0,
  }));
  const dreams = JSON.stringify(examples);
  const labels = JSON.stringify(examples.flatMap(({ id, labels }) => labels.map((label) => ({ dream: id, ...label }))));
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare(
      `INSERT INTO dreams (id, recorded_at, duration_ms, status, status_at, title, transcript, language,
         audio_type, audio_bytes, audio, vividness, lucid, example, account_id)
       SELECT value ->> 'id', value ->> 'at', 60000, 'tagged', ?2, value ->> 'title', value ->> 'text', 'en',
         '', 0, 'deleted', value ->> 'vividness', value ->> 'lucid', 1, ?3 FROM json_each(?1)`,
    ).bind(dreams, Date.now(), account),
    env.TEXT_DB.prepare(
      "INSERT OR IGNORE INTO labels (account_id, kind, name) SELECT ?2, value ->> 'kind', value ->> 'name' FROM json_each(?1)",
    ).bind(labels, account),
    env.TEXT_DB.prepare(
      `INSERT OR IGNORE INTO dream_labels (dream_id, label_id)
       SELECT value ->> 'dream', labels.id FROM json_each(?1)
       JOIN labels ON labels.account_id = ?2 AND labels.kind = value ->> 'kind' AND labels.name = value ->> 'name'`,
    ).bind(labels, account),
  ]);
  return readStorage(env, account);
}

/** Your own dreams stay. Recaps that may tell about an example go too, and can be written again. */
export async function removeExamples(env: Env, account: number): Promise<Response> {
  await eraseMedia(env, await exampleIds(env, account));
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare(
      `DELETE FROM recaps WHERE account_id = ?1
         AND created_at >= (SELECT MIN(status_at) FROM dreams WHERE account_id = ?1 AND example = 1)
         AND EXISTS (SELECT 1 FROM dreams WHERE account_id = ?1 AND example = 1 AND recorded_at >= from_at AND recorded_at < to_at)`,
    ).bind(account),
    env.TEXT_DB.prepare("DELETE FROM dreams WHERE account_id = ? AND example = 1").bind(account),
    removeUnusedLabels(env, account),
  ]);
  return readStorage(env, account);
}

async function exampleIds(env: Env, account: number): Promise<string[]> {
  const { results } = await env.TEXT_DB.prepare("SELECT id FROM dreams WHERE account_id = ? AND example = 1")
    .bind(account)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
}
