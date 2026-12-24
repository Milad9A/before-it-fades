// Starts the real server with a local database, for one test script.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CODE = "a-long-test-setup-code";
export const makeDataDir = () => mkdtemp(join(tmpdir(), "before-it-fades-"));

/** Runs the test with a server, and cleans up afterwards. Every test script needs its own port. */
export async function withServer(port, data, test) {
  const url = `http://localhost:${port}`;
  let log = "";
  const addToLog = (text) => (log += text);
  const server = spawn(
    "npx",
    ["wrangler", "dev", "-c", "test/wrangler.jsonc", "--port", `${port}`, "--persist-to", data, "--var", `SETUP_CODE:${CODE}`],
    { detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [server.stdout, server.stderr]) stream.on("data", addToLog);
  try {
    await until("the server starts", async () => (await fetch(url).catch(() => null))?.ok, 40_000);
    await test(url, addToLog);
    console.log("\nAll good.");
  } catch (error) {
    console.error(error, "\n--- server log ---\n", log.slice(-3000));
    process.exitCode = 1;
  } finally {
    process.kill(-server.pid);
    await rm(data, { recursive: true, force: true });
  }
}

export async function step(name, work) {
  const start = Date.now();
  await work();
  console.log(`✓ ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
}

export async function until(what, check, timeout = 10_000) {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting until ${what}`);
}

export const names = (dream) => dream.labels.map(({ name }) => name).sort();
