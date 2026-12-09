'use client';

import {
  FileTree,
  type FileTreePreloadedData,
  useFileTree,
} from '@pierre/trees/react';
import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useTreesDevSettings } from '../_components/TreesDevSettingsProvider';
import { type AospSeed, streamOptions } from '../_lib/aospStream';
import { streamAosp } from '../_lib/streamAosp';
import { useDemoInput } from '../_lib/useDemoInput';

interface Props {
  seed: AospSeed;
  preloadedData: FileTreePreloadedData;
}

const number = new Intl.NumberFormat('en-US');
const button =
  'rounded-md px-3 py-1.5 text-sm hover:bg-neutral-500/10 focus-visible:outline-2';

export function StreamingDemo(props: Props) {
  const { flattenEmptyDirectories } = useTreesDevSettings();
  const [attempt, setAttempt] = useState(0);
  return (
    <Run
      key={String(flattenEmptyDirectories) + attempt}
      flattenEmptyDirectories={flattenEmptyDirectories}
      {...props}
      replay={() => setAttempt((n) => n + 1)}
    />
  );
}

function Run({
  seed,
  preloadedData,
  replay,
  flattenEmptyDirectories,
}: Props & { replay: () => void; flattenEmptyDirectories: boolean }) {
  const input = useDemoInput(seed.paths);
  const { model } = useFileTree({
    ...streamOptions,
    ...input,
    flattenEmptyDirectories,
  });
  const [stats, setStats] = useState({
    files: seed.paths.length,
    elapsed: 0,
    waits: 0,
    waitMs: 0,
  });
  const [error, setError] = useState<string>();

  useEffect(() => {
    const start = performance.now();
    let files = seed.paths.length;
    let waits = 0;
    let waitMs = 0;
    let waitingSince: number | undefined;
    let frame = 0;
    let last = start;
    let disposed = false;
    const run = model.streamPaths(
      ({ signal }) =>
        streamAosp(seed, signal, (n) => {
          files = n;
        }),
      {
        after: seed.paths.at(-1),
        estimatedVisibleRowCount: flattenEmptyDirectories
          ? seed.flattenedRows
          : seed.rows,
      }
    );

    // Sample the rendered gap once per frame. Keep the meter off the path
    // of individual commits and stop sampling on completion or unmount.
    function sample(now: number, done = false) {
      const gap =
        !done &&
        model
          .getFileTreeContainer()
          ?.shadowRoot?.querySelector('[data-file-tree-stream-gap]') != null;
      if (gap && waitingSince == null) {
        waits++;
        waitingSince = now;
      } else if (!gap && waitingSince != null) {
        waitMs += now - waitingSince;
        waitingSince = undefined;
      }
      if (done || now - last >= 120) {
        setStats({
          files,
          elapsed: now - start,
          waits,
          waitMs: waitMs + (waitingSince == null ? 0 : now - waitingSince),
        });
        last = now;
      }
      if (!done) frame = requestAnimationFrame(sample);
    }
    frame = requestAnimationFrame(sample);
    void run.done.then((result) => {
      if (disposed) return;
      cancelAnimationFrame(frame);
      files = seed.paths.length + result.committed;
      if (result.status === 'error') setError(String(result.error));
      sample(performance.now(), true);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      run.cancel();
    };
  }, [model, seed, flattenEmptyDirectories]);

  // Exercise exactly the same range as a native scrollbar drag, including
  // positions the model cannot resolve to a path yet.
  function jump(fraction: number) {
    const pane = model
      .getFileTreeContainer()
      ?.shadowRoot?.querySelector('[data-file-tree-virtualized-scroll]');
    if (pane != null)
      pane.scrollTop = fraction * (pane.scrollHeight - pane.clientHeight);
  }

  const complete = stats.files === seed.files;
  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-4">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Streaming AOSP</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Scroll, select a file or fold a directory while the Android source
          tree loads. Jump ahead to see how quickly the listing catches up.
        </p>
      </header>
      <div className="bg-background overflow-hidden rounded-xl border border-[var(--color-border)]">
        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--color-border)] px-2 py-1.5">
          <div>
            <button type="button" className={button} onClick={() => jump(0)}>
              Top
            </button>
            <button type="button" className={button} onClick={() => jump(0.5)}>
              Halfway
            </button>
            <button type="button" className={button} onClick={() => jump(1)}>
              End
            </button>
          </div>
          <button
            type="button"
            onClick={replay}
            className={button + ' inline-flex items-center gap-1.5'}
          >
            <RotateCcw size={14} /> Replay
          </button>
        </div>
        <FileTree
          model={model}
          preloadedData={preloadedData}
          style={{ height: 'clamp(320px, 64dvh, 820px)' }}
        />
        <div className="h-0.5 bg-neutral-500/10" aria-hidden="true">
          <div
            className="h-full origin-left bg-blue-500"
            style={{ transform: `scaleX(${stats.files / seed.files})` }}
          />
        </div>
        <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-3 text-sm tabular-nums">
          <span data-loaded={stats.files}>
            {number.format(stats.files)} / {number.format(seed.files)} files
          </span>
          <span className="text-muted-foreground">
            {error != null ? 'Stopped' : complete ? 'Loaded' : 'Streaming'} ·{' '}
            {(stats.elapsed / 1000).toFixed(1)} s
          </span>
          <span data-waits={stats.waits}>
            {stats.waits} viewport {stats.waits === 1 ? 'wait' : 'waits'} ·{' '}
            {number.format(Math.round(stats.waitMs))} ms
          </span>
        </div>
      </div>
      {error != null && (
        <p role="alert" className="text-sm">
          {error}. Replay to try again.
        </p>
      )}
      <p className="text-muted-foreground text-xs leading-relaxed">
        All folders start open. The first {number.format(seed.paths.length)}{' '}
        files come with the page. A worker decodes the download, and Trees adds
        up to 128 paths per main-thread commit. A wait counts each time unloaded
        rows enter the viewport.
      </p>
    </section>
  );
}
