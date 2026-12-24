# Before It Fades

Tap once after waking and talk: a dream journal for the iPhone Home Screen. The idea and the
roadmap are in [the blueprint](Dream_app_blueprint_web_app.pdf). This is step 2, the first version:
passkey login, recording, quick questions, automatic text, title and tags, a journal to search and
edit, and an export of everything.

## How it works

One Cloudflare Worker serves the app (`src/app`, `public`) and the server (`src/worker`).

- **Recording.** Audio is written to the phone every second. It is removed only after the server
  has checked that every part arrived. Without a connection it waits and is sent later.
- **Storage.** Two D1 databases, `before-it-fades-text` and `before-it-fades-recordings`, created in
  the Cloudflare dashboard with EU jurisdiction and connected by ID in `wrangler.jsonc`. The app creates
  and updates its own tables (`src/worker/schema.ts`).
- **Audio is stored as base64 text in parts.** Rows can hold at most 2 MB, and binary values would
  cost more CPU than the free plan's 10 ms per request.
- **Quick questions.** Every tap is kept on the phone at once and sent after the recording.
- **Text, title and tags.** Whisper writes the text, then Gemma suggests a title, people, places,
  a feeling and tags, both on Workers AI (`src/worker/ai.ts`). The models are set in
  `src/worker/settings.ts`. A step that fails, or finds the daily free allowance used up, is picked up
  again when the app is open later. What you tapped or edited yourself is never replaced.
- **Export.** The phone builds a zip with every recording, `dreams.txt` to read and `dreams.json`
  for other apps. Nothing extra is stored on the server.
- **Login.** A passkey, created once with the `SETUP_CODE` secret from the Cloudflare dashboard.
  A used code never works again. To add a passkey later, set a new code of at least 16 characters.

## Deploying

Every push to `master` is deployed by Workers Builds with `npx wrangler deploy`. The passkey belongs
to the address, so renaming the Worker or the account's workers.dev subdomain means registering again.

## Checking changes

`npm ci && npm test` checks the types, opens a database of the first version in the current one
(`test/upgrade.mjs`) and runs the whole app in a browser (`test/e2e.mjs`), with a stand-in for
Workers AI. It needs Playwright with Chromium installed on the machine.
