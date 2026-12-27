import { currentAccount } from "./account";
import * as store from "./store";

const CHUNK_MS = 1000;
const BITS_PER_SECOND = 32_000; // plenty for speech: about 0.5 MB for two minutes
const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/mp4"]; // Safari, then others

export interface FinishedRecording extends store.CompleteRecording {
  audio: Blob;
  /** False if the phone's storage failed, so the audio only exists while the app stays open. */
  stored: boolean;
}

/** Held while recording, so another tab doesn't mistake the recording for an abandoned one. */
export const recordingLock = (id: string) => `recording ${id}`;

export class Recording {
  readonly id = crypto.randomUUID();
  readonly recordedAt = Date.now();
  private readonly account = currentAccount();
  readonly finished: Promise<FinishedRecording>;

  private readonly chunks: Blob[] = [];
  private stored = true;
  private writes: Promise<unknown>;
  private wakeLock?: WakeLockSentinel;

  static async start(onMicPaused: (paused: boolean) => void): Promise<Recording> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    try {
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: BITS_PER_SECOND });
      return new Recording(stream, recorder, onMicPaused);
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      throw error;
    }
  }

  private constructor(
    stream: MediaStream,
    private readonly recorder: MediaRecorder,
    onMicPaused: (paused: boolean) => void,
  ) {
    let release = () => {};
    void navigator.locks.request(recordingLock(this.id), () => new Promise<void>((done) => (release = done)));

    recorder.ondataavailable = ({ data }) => {
      if (data.size === 0) return;
      const number = this.chunks.push(data) - 1;
      this.write(async () => store.saveChunk(this.id, number, await data.arrayBuffer()));
    };
    // This also runs when iOS ends the recording by itself, for example for a phone call.
    this.finished = new Promise((resolve) => {
      recorder.onstop = async () => {
        const durationMs = Date.now() - this.recordedAt;
        document.removeEventListener("visibilitychange", this.onVisibility);
        for (const track of stream.getTracks()) track.stop();
        void this.wakeLock?.release();
        const details = { ...this.details, durationMs };
        this.write(() => store.saveRecording(details));
        await this.writes;
        release();
        resolve({ ...details, audio: new Blob(this.chunks, { type: this.audioType }), stored: this.stored });
      };
    });
    recorder.onerror = () => this.stop();
    for (const track of stream.getAudioTracks()) {
      track.onended = () => this.stop();
      track.onmute = () => onMicPaused(true);
      track.onunmute = () => onMicPaused(false);
    }

    recorder.start(CHUNK_MS);
    this.writes = store
      .saveRecording(this.details)
      .catch(this.onStoreError);
    document.addEventListener("visibilitychange", this.onVisibility);
    void this.keepAwake();
  }

  stop(): void {
    if (this.recorder.state !== "inactive") this.recorder.stop();
  }

  private get details(): store.StoredRecording {
    return { id: this.id, account: this.account, recordedAt: this.recordedAt, audioType: this.audioType };
  }

  private get audioType(): string {
    return this.recorder.mimeType || "audio/mp4";
  }

  private write(work: () => Promise<unknown>): void {
    this.writes = this.writes.then(work).catch(this.onStoreError);
  }

  private onStoreError = (error: unknown): void => {
    console.error("Storing the audio on this phone failed", error);
    this.stored = false;
  };

  private onVisibility = (): void => {
    // Leaving the app: write what there is, in case iOS doesn't let the app come back.
    if (document.hidden && this.recorder.state === "recording") this.recorder.requestData();
    if (!document.hidden) void this.keepAwake();
  };

  private async keepAwake(): Promise<void> {
    this.wakeLock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    if (this.recorder.state === "inactive") void this.wakeLock?.release();
  }
}
