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
/** A free D1 database holds 500 MB. The rest is headroom for the database's own bookkeeping. */
export const RECORDINGS_LIMIT = 450_000_000;
export const DREAMS_PER_PAGE = 50;
