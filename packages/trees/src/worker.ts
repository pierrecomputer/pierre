import { buildSharedCompact } from '@pierre/path-store-wat/shared';

/** Entry point for a trusted, single-use module worker. */
export function compactWorker(
  source: (input: unknown) => AsyncIterable<Uint8Array>
): (event: MessageEvent) => Promise<void> {
  return async ({ data }) => {
    try {
      self.postMessage(
        await buildSharedCompact(data.request, () => source(data.input))
      );
    } catch (error) {
      self.postMessage(String(error));
    }
  };
}
