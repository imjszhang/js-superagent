// A process-local hint, never a durable queue or ownership authority. The timer
// reconciles external writers and deadlines; commits coalesce into one extra pass.
export class PassScheduler {
  #pass; #timer; #queued = false; #generation = 0;
  constructor(pass, { intervalMs = 2000 } = {}) {
    this.#pass = pass;
    this.#timer = setInterval(() => this.#pass(), intervalMs);
  }
  request() {
    if (!this.#timer || this.#queued) return;
    this.#queued = true;
    const generation = this.#generation;
    queueMicrotask(() => {
      if (!this.#timer || generation !== this.#generation) return;
      this.#queued = false;
      this.#pass();
    });
  }
  stop() {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#queued = false;
    this.#generation++;
  }
}
