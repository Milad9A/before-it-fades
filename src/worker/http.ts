/** An error whose message is safe to show in the app. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return Response.json(data, { ...init, headers });
}

export async function readJson<T>(request: Request): Promise<Partial<T>> {
  const body = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) throw new HttpError(400, "The app sent something unreadable.");
  return body as Partial<T>;
}
