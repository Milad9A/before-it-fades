export const APP_NAME = "Before It Fades";

// Swap the AI models here.
export const TRANSCRIPTION_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const TAGGING_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const RECAP_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const SIMILARITY_MODEL = "@cf/google/embeddinggemma-2";
export const SCENE_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const PICTURE_MODEL = "@cf/black-forest-labs/flux-1-schnell";

export const SESSION_DAYS = 90;
export const MIN_SETUP_CODE_LENGTH = 16;
export const MAX_PARTS = 40;

// ---- Fair shares. Everybody uses the free plan of one Cloudflare account. ----

/** The account of whoever set up the app. */
export const OWNER = 1;
export const MAX_ACCOUNTS = 100;

/** A free D1 database holds 500 MB. What is left over is headroom for the database's own bookkeeping. */
export const OWNER_RECORDINGS = 250_000_000;
export const PERSON_RECORDINGS = 30_000_000;
/** For everybody but the owner together. Once it is full, new recordings only stay until their text is there. */
export const SHARED_RECORDINGS = 200_000_000;
/** Room for recordings that are waiting for their text while the shared part is full. */
export const WAITING_RECORDINGS = 25_000_000;

/** Of the 10,000 neurons a day. A two-minute dream takes about 110, and a picture 80. The rest is for the owner. */
export const PERSON_NEURONS = 600;
export const SHARED_NEURONS = 7_500;

export const DREAMS_A_DAY = 30;
export const DREAMS_PER_PAGE = 50;
