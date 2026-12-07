import { PathStore } from '../src';

const seed = Array.from({ length: 10_000 }, (_, i) => `src/f${i}`);
const adds = Array.from({ length: 4096 }, (_, i) => ({
  path: `src/f${seed.length + i}`,
  type: 'add' as const,
}));

// Compare the same ordered writes with and without child-patch preflight.
// Exclude construction, page preparation and the load attempt from timing.
function measure(pages: number, patch: boolean): number {
  const store = new PathStore({ initialExpansion: 'open', paths: seed });
  const attempt = patch ? store.beginChildLoad('src/') : null;
  const size = adds.length / pages;
  const chunks = Array.from({ length: pages }, (_, i) =>
    adds.slice(i * size, (i + 1) * size)
  );
  const start = performance.now();
  for (const operations of chunks) {
    if (attempt == null) {
      store.batch(operations);
    } else if (!store.applyChildPatch(attempt, { operations })) {
      throw new Error('Child page rejected');
    }
  }
  const elapsed = performance.now() - start;
  if (store.getVisibleCount() !== 1 + seed.length + adds.length) {
    throw new Error('Unexpected row count');
  }
  return elapsed;
}

const cases = [1, 64].flatMap((pages) =>
  [false, true].map((patch) => ({ pages, patch, samples: [] as number[] }))
);
for (let round = 0; round < 6; round++) {
  for (const { pages, patch, samples } of cases) {
    const elapsed = measure(pages, patch);
    if (round > 0) samples.push(elapsed);
  }
  cases.reverse();
}
for (const { pages, patch, samples } of cases) {
  const median = samples.sort((a, b) => a - b)[2];
  console.log(patch ? 'applyChildPatch' : 'batch', { pages, medianMs: median });
}
