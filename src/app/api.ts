import { startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import type { Answers, Dream, DreamEdit, Label, PatternData, Person, Profile, PublicDream, Recap, RecordingInfo, SimilarDream, StorageInfo } from "../shared";

export class ApiError extends Error {
  /** Status 0 means the server couldn't be reached. */
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const PATIENCE_MS = 120_000;
/** For what fills a screen: with a weak signal, saying so beats an empty page. */
const SCREEN_PATIENCE_MS = 20_000;

async function call(method: string, path: string, body?: string, type = "application/json"): Promise<Response> {
  const fillsScreen = method === "GET" && !path.includes("/parts/") && !path.includes("/picture");
  const init: RequestInit = { method, signal: AbortSignal.timeout(fillsScreen ? SCREEN_PATIENCE_MS : PATIENCE_MS) };
  if (body !== undefined) Object.assign(init, { body, headers: { "content-type": type } });
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, init);
  } catch (error) {
    const slow = (error as { name?: string }).name === "TimeoutError";
    throw new ApiError(0, slow ? "The server didn’t answer. The connection may be too weak." : "No connection.");
  }
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({}));
  throw new ApiError(response.status, error ?? `The server answered with error ${response.status}.`);
}

const post = async (path: string, data: unknown = {}) => (await call("POST", path, JSON.stringify(data))).json();

// A key is what src/app/password.ts makes of the password.
type LoggedIn = Promise<{ account: number }>;
export const join = (email: string, key: string): LoggedIn => post("join", { email, key });
export const login = (email: string, key: string): LoggedIn => post("login", { email, key });

export async function loginWithFaceId(): LoggedIn {
  const optionsJSON = await post("login/options");
  return post("login/verify", { response: await startAuthentication({ optionsJSON }) });
}

/** What to tell somebody after a login, or a passkey, that didn't work. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  const name = (error as { name?: string }).name;
  if (name === "InvalidStateError") return "This phone already has a passkey for the app.";
  if (name === "NotAllowedError" || name === "AbortError") return "Cancelled. Tap to try again.";
  return `That didn’t work (${name ?? "unknown error"}).`;
}

export const logout = () => post("logout");
/** The number of the account that is logged in. */
export const checkSession = async (): Promise<number> => (await (await call("GET", "session")).json()).account;

export interface Search {
  words?: string;
  label?: Label;
}

export async function listDreams(search: Search = {}, before?: number): Promise<{ dreams: Dream[]; more: boolean }> {
  const query = new URLSearchParams();
  if (search.words) query.set("q", search.words);
  if (search.label) {
    query.set("kind", search.label.kind);
    query.set("name", search.label.name);
  }
  if (before) query.set("before", `${before}`);
  return (await call("GET", `dreams?${query}`)).json();
}

/** Newest first. */
export async function listAllDreams(): Promise<Dream[]> {
  const dreams: Dream[] = [];
  for (let more = true; more; ) {
    const page = await listDreams({}, dreams.at(-1)?.recordedAt);
    dreams.push(...page.dreams);
    more = page.more;
  }
  return dreams;
}

export async function readDream(id: string): Promise<Dream> {
  return (await call("GET", `dreams/${id}`)).json();
}

export async function readPatterns(since: number): Promise<PatternData> {
  return (await call("GET", `patterns?since=${since}`)).json();
}

export const writeRecap = (month: string, from: number, to: number): Promise<Recap> =>
  post(`recaps/${month}`, { from, to });

export async function listLabels(): Promise<Label[]> {
  return (await (await call("GET", "labels")).json()).labels;
}

/** Asks the server to carry on with a dream: its text, or its title and tags. */
export const processDream = (id: string): Promise<Dream> => post(`dreams/${id}/process`);

export const saveAnswers = (id: string, answers: Answers) =>
  call("PUT", `dreams/${id}/answers`, JSON.stringify(answers));

export async function editDream(id: string, edit: DreamEdit): Promise<Dream> {
  return (await call("PATCH", `dreams/${id}`, JSON.stringify(edit))).json();
}

export async function starDream(id: string, starred: boolean): Promise<Dream> {
  return (await call("PUT", `dreams/${id}/star`, JSON.stringify({ starred }))).json();
}

export async function shareDream(id: string, isPublic: boolean): Promise<Dream> {
  return (await call("PUT", `dreams/${id}/public`, JSON.stringify({ public: isPublic }))).json();
}

export interface PublicPage {
  dreams: PublicDream[];
  more: boolean;
  /** Only when asked for one account, and null if it is private. */
  person?: Person | null;
}

/** What others share, the newest first: everybody, the people you follow, or one account. */
export async function listPublic({ account, following }: { account?: number; following?: boolean }, before?: number): Promise<PublicPage> {
  const query = new URLSearchParams();
  if (account) query.set("account", `${account}`);
  if (following) query.set("following", "yes");
  if (before) query.set("before", `${before}`);
  return (await call("GET", `public?${query}`)).json();
}

/** People with a public account, by username or name. Without any words, it's the ones you follow. */
export async function findPeople(words = ""): Promise<Person[]> {
  return (await (await call("GET", `public/people?${new URLSearchParams({ q: words })}`)).json()).people;
}

export async function follow(account: number, following: boolean): Promise<{ following: boolean }> {
  return (await call(following ? "PUT" : "DELETE", `follows/${account}`)).json();
}

export async function deleteRecording(id: string): Promise<Dream> {
  return (await call("DELETE", `dreams/${id}/recording`)).json();
}

export const deleteDream = (id: string) => call("DELETE", `dreams/${id}`);
export const deleteEverything = () => call("DELETE", "dreams");
export const deleteAccount = () => call("DELETE", "account");


export async function readStorage(): Promise<StorageInfo> {
  return (await call("GET", "settings")).json();
}

export async function setKeepRecordings(keepRecordings: boolean): Promise<StorageInfo> {
  return (await call("PUT", "settings", JSON.stringify({ keepRecordings }))).json();
}

export async function readProfile(): Promise<Profile> {
  return (await call("GET", "profile")).json();
}

export async function saveProfile(change: { name?: string; username?: string; picture?: string }): Promise<Profile> {
  return (await call("PATCH", "profile", JSON.stringify(change))).json();
}

/** `older` also shares the dreams from before, except for the ones that you kept to yourself. */
export async function setPublic(isPublic: boolean, older = false): Promise<Profile> {
  return (await call("PUT", "profile/public", JSON.stringify({ public: isPublic, older }))).json();
}

/** The current key is only needed when the profile says so. */
export async function changeLogin(email: string, key: string, currentKey?: string): Promise<Profile> {
  return (await call("PUT", "profile/login", JSON.stringify({ email, key, currentKey }))).json();
}

export const prepareFaceId = (currentKey?: string): Promise<PublicKeyCredentialCreationOptionsJSON> =>
  post("passkeys/options", { currentKey });

export const addFaceId = async (optionsJSON: PublicKeyCredentialCreationOptionsJSON): Promise<Profile> =>
  post("passkeys", { response: await startRegistration({ optionsJSON }) });

export async function removePasskey(id: string): Promise<Profile> {
  return (await call("DELETE", `passkeys/${id}`)).json();
}

export async function addExamples(): Promise<StorageInfo> {
  return (await call("PUT", "examples", JSON.stringify({ offset: new Date().getTimezoneOffset() }))).json();
}
export async function removeExamples(): Promise<StorageInfo> {
  return (await call("DELETE", "examples")).json();
}

export async function readPushKey(): Promise<string> {
  return (await (await call("GET", "reminder")).json()).publicKey;
}
export const saveReminder = (reminder: { endpoint: string; time: string; timeZone: string }) =>
  call("PUT", "reminder", JSON.stringify(reminder));
export const deleteReminder = (endpoint: string) => call("DELETE", "reminder", JSON.stringify({ endpoint }));
export const tryReminder = (endpoint: string) => post("reminder/try", { endpoint });

export async function startUpload(id: string, info: RecordingInfo): Promise<{ saved: boolean }> {
  return (await call("PUT", `dreams/${id}`, JSON.stringify(info))).json();
}
export const uploadPart = (id: string, part: number, data: string) =>
  call("PUT", `dreams/${id}/parts/${part}`, data, "text/plain");
export const finishUpload = (id: string): Promise<{ saved: boolean }> => post(`dreams/${id}/complete`);

export async function downloadAudio(dream: Dream): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let part = 0; part < dream.audioParts; part++) {
    parts.push(fromBase64(await (await call("GET", `dreams/${dream.id}/parts/${part}`)).text()));
  }
  return new Blob(parts, { type: dream.audioType });
}

export const fromBase64 = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

export const drawPicture = (id: string): Promise<Dream> => post(`dreams/${id}/picture`);

export async function deletePicture(id: string): Promise<Dream> {
  return (await call("DELETE", `dreams/${id}/picture`)).json();
}

export const downloadPicture = (id: string) => picture(`dreams/${id}/picture`);
export const downloadPublicPicture = (id: string) => picture(`public/picture/${id}`);

async function picture(path: string): Promise<Blob> {
  const base64 = await (await call("GET", path)).text();
  return new Blob([fromBase64(base64)], { type: base64.startsWith("iVBOR") ? "image/png" : "image/jpeg" });
}

export async function similarDreams(id: string): Promise<{ dreams: SimilarDream[]; more: boolean }> {
  return (await call("GET", `dreams/${id}/similar`)).json();
}
