'use client';

import {
  type FileTreeLoadConnection,
  preparePresortedFileTreeInput,
} from '@pierre/trees';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { wasmEngine } from '@pierre/trees/wasm';
import { useEffect, useRef, useState } from 'react';

const input = {
  preparedInput: preparePresortedFileTreeInput([
    'src/',
    'vendor/',
    'README.md',
  ]),
  unloadedDirectories: ['src/'],
  initialExpandedPaths: ['vendor/'],
};
const control =
  'rounded-md border border-[var(--color-border)] px-3 py-1.5 text-sm disabled:opacity-40';
type Stage = 'Ready' | 'Page 2 paused' | 'Page 2 failed' | 'Complete';
const streamSize = 16384;

export function FolderLoadingDemo() {
  const [engine, setEngine] = useState('JS');
  return (
    <section className="mx-auto w-full max-w-xl space-y-4 p-4">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Folder loading</h1>
        <select
          aria-label="Store engine"
          className={control}
          value={engine}
          onChange={(event) => setEngine(event.target.value)}
        >
          <option>JS</option>
          <option>Wasm</option>
        </select>
      </header>
      <p className="text-muted-foreground text-sm">
        Open <code>src/</code> and navigate the first page. Close the folder
        before releasing the second page, or fail it and retry.
      </p>
      <FolderExample key={engine} wasm={engine === 'Wasm'} />
    </section>
  );
}

function FolderExample({ wasm }: { wasm: boolean }) {
  const { model } = useFileTree({
    ...input,
    engine: wasm ? wasmEngine : undefined,
  });
  const [stage, setStage] = useState<Stage>('Ready');
  const [requests, setRequests] = useState(0);
  const [streamed, setStreamed] = useState(0);
  const connection = useRef<FileTreeLoadConnection | null>(null);
  const release = useRef<((ok: boolean) => void) | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const source = model.loadOnExpand(async (path, { cursor, signal }) => {
      setRequests((n) => n + 1);
      if (path === 'src/lib/') return { paths: ['src/lib/parser.ts'] };
      if (cursor == null) {
        performance.clearMarks('trees:first-page-ready');
        performance.mark('trees:first-page-ready');
        return {
          paths: ['src/lib/', 'src/main.ts'],
          unloadedDirectories: ['src/lib/'],
          nextCursor: 'second',
        };
      }
      setStage('Page 2 paused');
      const ok = await new Promise<boolean>((resolve) => {
        const cancel = () => resolve(false);
        signal.addEventListener('abort', cancel, { once: true });
        release.current = (value) => {
          signal.removeEventListener('abort', cancel);
          resolve(value);
        };
      });
      if (signal.aborted) throw new Error('Cancelled');
      release.current = null;
      setStage(ok ? 'Complete' : 'Page 2 failed');
      if (!ok) throw new Error('Listing interrupted');
      return { paths: ['src/util.ts'] };
    });
    connection.current = source;
    return () => {
      window.clearInterval(timer.current);
      source.dispose();
    };
  }, [model]);

  // Simulate an independent ordered source using ordinary synchronous batches.
  function stream() {
    if (timer.current != null) return;
    let count = 0;
    timer.current = window.setInterval(() => {
      model.batch(
        Array.from({ length: 128 }, (_, index) => ({
          type: 'add',
          path: `vendor/file${count + index}.ts`,
        }))
      );
      count += 128;
      setStreamed(count);
      if (count === streamSize) window.clearInterval(timer.current);
    }, 16);
  }

  function reset() {
    window.clearInterval(timer.current);
    timer.current = undefined;
    model.resetPaths(input);
    release.current = null;
    setStage('Ready');
    setRequests(0);
    setStreamed(0);
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={control}
          onClick={() =>
            model.setExpandedPaths(['vendor/', 'src/', 'src/lib/'])
          }
        >
          Restore src/lib/
        </button>
        <button
          type="button"
          className={control}
          onClick={stream}
          disabled={streamed > 0}
        >
          Stream vendor/
        </button>
        <button type="button" className={control} onClick={reset}>
          Reset
        </button>
      </div>
      <div className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-white p-2 dark:bg-black">
        <FileTree model={model} style={{ height: 280 }} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={control}
          disabled={stage !== 'Page 2 paused'}
          onClick={() => release.current?.(true)}
        >
          Release page
        </button>
        <button
          type="button"
          className={control}
          disabled={stage !== 'Page 2 paused'}
          onClick={() => release.current?.(false)}
        >
          Fail page
        </button>
        <button
          type="button"
          className={control}
          disabled={stage !== 'Page 2 failed'}
          onClick={() => connection.current?.retry('src/')}
        >
          Retry
        </button>
      </div>
      <div className="text-muted-foreground flex flex-wrap gap-x-4 text-sm tabular-nums">
        <span role="status">{stage}</span>
        <span>{requests} requests</span>
        <span data-streamed={streamed}>
          {streamed.toLocaleString('en-US')} vendor files
        </span>
      </div>
    </>
  );
}
