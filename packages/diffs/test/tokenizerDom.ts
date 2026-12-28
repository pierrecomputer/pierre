import { expect } from 'bun:test';

import { type DomHandle, installDom, waitFor } from './domHarness';

// Count real background slices, including any follow-up a slice schedules.
// Rendering all rows to poll for their colors would itself finish tokenization.
export function installTokenizerDom(): DomHandle & {
  settle(): Promise<void>;
} {
  const dom = installDom();
  let pending = 0;

  // Shiki posts to the window.
  globalThis.postMessage = (message: unknown) => {
    pending++;
    dom.window.postMessage(message, '*');
  };
  dom.window.addEventListener('message', () => pending--);

  // Highlights uses a private channel. Preserve its asynchronous delivery.
  const Channel = globalThis.MessageChannel;
  globalThis.MessageChannel = class extends Channel {
    constructor() {
      super();
      const post = this.port2.postMessage.bind(this.port2);
      this.port2.postMessage = (message: unknown) => {
        pending++;
        post(message);
      };
      this.port1.addEventListener('message', () => pending--);
    }
  };

  return {
    ...dom,
    async settle() {
      // A render can postpone background tokenization until the next frame.
      await dom.flushFrames();
      await waitFor(() => pending === 0, { timeout: 2000 });
      expect(pending).toBe(0);
    },
    cleanup() {
      globalThis.MessageChannel = Channel;
      dom.cleanup();
    },
  };
}
