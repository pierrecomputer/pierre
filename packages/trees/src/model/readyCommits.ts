interface Turn {
  path?: string;
  grant(): void;
}

const FOREGROUND_LIMIT = 4;

// Only ready sources wait here. Resolving one turn runs its synchronous
// commit in the following microtask, before the next browser task.
export class ReadyCommits {
  readonly #waiting = new Set<Turn>();
  #scheduled = false;
  #channel?: MessageChannel;
  #foreground = 0;

  constructor(private readonly isOpen: (path: string) => boolean) {}

  public wait(signal: AbortSignal, path?: string): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const turn: Turn = {
        path,
        grant: () => {
          this.#waiting.delete(turn);
          signal.removeEventListener('abort', turn.grant);
          resolve();
        },
      };
      this.#waiting.add(turn);
      signal.addEventListener('abort', turn.grant, { once: true });
      this.#schedule();
    });
  }

  // Re-evaluate visibility on dispatch. FIFO within each class, with a
  // turn for the oldest background job after four foreground commits.
  #dispatch = (): void => {
    this.#scheduled = false;
    const preferOpen = this.#foreground < FOREGROUND_LIMIT;
    let chosen: Turn | undefined;
    let open = false;
    for (const turn of this.#waiting) {
      const foreground = turn.path != null && this.isOpen(turn.path);
      if (chosen == null || foreground === preferOpen) {
        chosen = turn;
        open = foreground;
      }
      if (foreground === preferOpen) break;
    }
    this.#foreground = open ? this.#foreground + 1 : 0;
    chosen?.grant();
    // The selected producer can immediately request another turn. Reuse
    // the channel across those commits and close both ports when idle.
    queueMicrotask(() => {
      if (this.#waiting.size > 0) this.#schedule();
      else {
        this.#foreground = 0;
        this.#channel?.port1.close();
        this.#channel?.port2.close();
        this.#channel = undefined;
      }
    });
  };

  // Nested timers can add several milliseconds to every 128 paths.
  // Message tasks yield independently of animation frames or tab visibility.
  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    if (typeof MessageChannel === 'undefined') {
      setTimeout(this.#dispatch, 0);
      return;
    }
    if (this.#channel == null) {
      this.#channel = new MessageChannel();
      this.#channel.port1.onmessage = this.#dispatch;
    }
    this.#channel.port2.postMessage(null);
  }
}
