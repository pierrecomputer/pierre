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

const SCROLL_BURST_MS = 2;
const SCROLL_IDLE_MS = 32;

// Native scroll events run with the display's frame cadence. Give the stream
// a short burst between updates while a few viewports of data are ready.
// The timeout releases a stationary or hidden tree without depending on rAF.
export class StreamScrollBudget {
  #deadline = 0;
  #burstEnd = 0;
  #wake?: () => void;

  constructor(private readonly now: () => number = () => performance.now()) {}

  public scroll(ahead: boolean): void {
    const now = this.now();
    this.#deadline = ahead ? now + SCROLL_IDLE_MS : 0;
    // A woken producer has already requested its first turn.
    this.#burstEnd = this.#wake == null ? 0 : now + SCROLL_BURST_MS;
    this.#wake?.();
  }

  // At most one stream producer waits here. Folder pages go straight to
  // ReadyCommits, and one slow synchronous commit can exceed the budget.
  public wait(signal: AbortSignal): Promise<void> | undefined {
    if (this.#deadline === 0 || signal.aborted) return;
    const now = this.now();
    if (now >= this.#deadline) {
      this.#deadline = 0;
      return;
    }
    if (this.#burstEnd === 0) this.#burstEnd = now + SCROLL_BURST_MS;
    if (now < this.#burstEnd) return;
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', wake);
        this.#wake = undefined;
        resolve();
      };
      const timer = setTimeout(wake, Math.ceil(this.#deadline - now));
      this.#wake = wake;
      signal.addEventListener('abort', wake, { once: true });
    });
  }
}
