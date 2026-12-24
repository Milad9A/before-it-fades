import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { Dream, RecordingInfo } from "../shared";

export class ApiError extends Error {
  /** Status 0 means the server couldn't be reached. */
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function call(method: string, path: string, body?: string, type = "application/json"): Promise<Response> {
  const init: RequestInit = { method, signal: AbortSignal.timeout(120_000) };
  if (body !== undefined) Object.assign(init, { body, headers: { "content-type": type } });
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, init);
  } catch {
    throw new ApiError(0, "No connection.");
  }
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({}));
  throw new ApiError(response.status, error ?? `The server answered with error ${response.status}.`);
}

const post = async (path: string, data: unknown = {}) => (await call("POST", path, JSON.stringify(data))).json();

export async function register(code: string): Promise<void> {
  const optionsJSON = await post("register/options", { code });
  await post("register/verify", { code, response: await startRegistration({ optionsJSON }) });
}

export async function login(): Promise<void> {
  const optionsJSON = await post("login/options");
  await post("login/verify", { response: await startAuthentication({ optionsJSON }) });
}

export const logout = () => post("logout");
export const checkSession = () => call("GET", "session");

export async function listDreams(before?: number): Promise<{ dreams: Dream[]; more: boolean }> {
  return (await call("GET", `dreams${before ? `?before=${before}` : ""}`)).json();
}

export const transcribe = (id: string): Promise<Dream> => post(`dreams/${id}/transcribe`);

export async function startUpload(id: string, info: RecordingInfo): Promise<{ saved: boolean }> {
  return (await call("PUT", `dreams/${id}`, JSON.stringify(info))).json();
}
export const uploadPart = (id: string, part: number, data: string) =>
  call("PUT", `dreams/${id}/parts/${part}`, data, "text/plain");
export const finishUpload = (id: string): Promise<{ saved: boolean }> => post(`dreams/${id}/complete`);

export async function downloadAudio(dream: Dream): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let part = 0; part < dream.audioParts; part++) {
    const base64 = await (await call("GET", `dreams/${dream.id}/parts/${part}`)).text();
    parts.push(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
  }
  return new Blob(parts, { type: dream.audioType });
}
