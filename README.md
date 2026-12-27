# Before It Fades

Tap once after waking and talk: a dream journal for the iPhone Home Screen. The idea and the
roadmap are in [the blueprint](Dream_app_blueprint_web_app.pdf). So far it has steps 2, 4 and 5:
recording, quick questions, automatic text, title and tags, a journal to search and edit, an export of
everything, patterns with a monthly recap, similar dreams, pictures of dreams, cards to share, and a
reminder. There is one account, with a profile. Step 3, letting friends in, comes later.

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
- **Keeping recordings.** A free database holds 500 MB. Before a new recording would go over 450 MB,
  the oldest ones are deleted. Starred recordings, and ones whose text isn't there yet, are never
  deleted automatically, and texts always stay (`src/worker/recordings.ts`). With "Keep recordings"
  turned off in Settings, each new recording is deleted once its text is ready.
- **Patterns.** The server sends every dream's date and tags, and the phone does the counting
  (`src/app/insights.ts`), because it knows the time zone. A connection is only shown when it is
  unlikely to be chance, and the bar goes up with the number of things that are compared.
- **Monthly recap.** Gemma writes it from the texts of the month (`src/worker/patterns.ts`): by itself
  the first time you look at a month that is over, or when you ask. Deleting a dream also deletes the
  recap of its month, which can then be written again.
- **Dreams like this one.** EmbeddingGemma turns each text into 256 numbers, once, the first time they
  are needed. The server compares them and names up to three dreams that stand out (`src/worker/similar.ts`).
- **Pictures.** Only drawn when you tap "Draw this dream": Gemma describes a scene without any names,
  and FLUX.1 paints it (`src/worker/pictures.ts`). Pictures share the 450 MB with the recordings, but
  no recording is ever deleted to make room for a picture.
- **Reminder.** Off until you turn it on in Settings. Every five minutes a Cron Trigger looks whether it is time
  (`src/worker/reminders.ts`), and sends nothing on days when you have already told a dream. The message goes
  through Apple's push service without any content: its text is part of the app. The key for signing it is made
  by the app and kept in the text database.
- **Sharing.** The phone draws a dream as a card (`src/app/card.ts`), with or without its text, its picture and
  your name, and opens the share sheet. Nothing is published.
- **Example dreams.** Settings can add about 50 made-up dreams to try the patterns with
  (`src/worker/examples.ts`), and remove exactly those again.
- **Export.** The phone builds a zip with every recording and picture, `dreams.txt` to read and `dreams.json`
  for other apps, or a PDF like a book (`src/app/book.ts`). It draws the pages itself, so any language works,
  and puts the words invisibly on top, so they can be searched. Nothing extra is stored on the server.
- **Login.** An email address and a password, and optionally a passkey, which the iPhone shows as Face ID.
  A password has to be slow to check, which doesn't fit into the free plan's 10 ms, so the phone does the
  slow part (`src/app/password.ts`) and the server only gets and hashes the result (`src/worker/password.ts`).
  After ten wrong passwords in 15 minutes the server stops checking them; Face ID still works then.
- **Registering.** Only with the `SETUP_CODE` secret from the Cloudflare dashboard, of at least 16 characters.
  A code works once. The app never sends mail, so after forgetting the password you log in with Face ID and
  set a new one, or use a new setup code. That keeps the dreams and logs out every device.
- **Profile.** A name and a picture: one of twelve animals (`public/animal-*.svg`), or your own photo, which
  the phone makes small and square before it is sent.

## Deploying

Every push to `master` is deployed by Workers Builds with `npx wrangler deploy`. Passkeys belong
to the address, so after renaming the Worker or the account's workers.dev subdomain only the password still works.

## Checking changes

`npm ci && npm test` checks the types and runs nine scripts side by side, with a stand-in for Workers
AI: `account`, `capture`, `journal`, `patterns`, `extras` and `share` use the whole app in a browser, `insights` checks the counting,
`storage` checks which recordings are deleted, and `upgrade` opens a database of the first version in
the current one.
The browser scripts need Playwright with Chromium, `unzip` and `pdftotext` installed on the machine.
