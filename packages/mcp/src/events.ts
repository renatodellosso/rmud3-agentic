export type HostEvent =
  | { type: "message"; text: string; at: number }
  | { type: "tookDamage"; amount: number; at: number }
  | { type: "died"; at: number }
  | { type: "connect"; at: number }
  | { type: "disconnect"; at: number };

export class EventBuffer {
  private readonly buffer: HostEvent[] = [];
  private cursor = 0;

  constructor(private readonly capacity = 100) {}

  push(event: HostEvent) {
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) {
      this.buffer.shift();
      if (this.cursor > 0) this.cursor--;
    }
  }

  drain(): HostEvent[] {
    const fresh = this.buffer.slice(this.cursor);
    this.cursor = this.buffer.length;
    return fresh;
  }

  recent(limit = 30): HostEvent[] {
    return this.buffer.slice(Math.max(0, this.buffer.length - limit));
  }
}
