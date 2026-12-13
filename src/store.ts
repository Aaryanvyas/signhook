import fs from "node:fs";
import path from "node:path";
import type { CapturedWebhook, ReplayAttempt } from "./types.js";

export class WebhookStore {
  private readonly filePath: string | null;
  private readonly maxEvents: number;
  private events: CapturedWebhook[] = [];

  constructor(options: { filePath?: string | null; maxEvents?: number } = {}) {
    this.filePath = options.filePath ?? null;
    this.maxEvents = options.maxEvents ?? 200;
    this.load();
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(parsed)) {
        this.events = parsed.slice(0, this.maxEvents);
      }
    } catch {
      this.events = [];
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.events, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  list(): CapturedWebhook[] {
    return this.events;
  }

  get(id: string): CapturedWebhook | undefined {
    return this.events.find((e) => e.id === id);
  }

  add(event: CapturedWebhook): CapturedWebhook {
    this.events.unshift(event);
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents;
    }
    this.persist();
    return event;
  }

  addReplay(eventId: string, attempt: ReplayAttempt): ReplayAttempt | null {
    const target = this.events.find((e) => e.id === eventId);
    if (!target) return null;
    target.replays.unshift(attempt);
    if (target.replays.length > 25) {
      target.replays.length = 25;
    }
    this.persist();
    return attempt;
  }

  clear(): void {
    this.events = [];
    this.persist();
  }
}
