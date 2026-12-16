'use client';

import {
  FileTree,
  type FileTreePreloadedData,
  useFileTree,
} from '@pierre/trees/react';
import { RotateCcw } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { useTreesDevSettings } from '../_components/TreesDevSettingsProvider';
import { type AospSeed, streamOptions } from '../_lib/aospStream';
import type { PreviewHost } from '../_lib/earlyTree';
import {
  compactAosp,
  createCompactWorker,
  streamAosp,
} from '../_lib/streamAosp';
import { useDemoInput } from '../_lib/useDemoInput';

interface Props {
  seed: AospSeed;
  preloadedData: FileTreePreloadedData;
}

interface Installer {
  source: FileTreePreloadedData;
  flatten: boolean;
  mount: () => void;
}

const number = new Intl.NumberFormat('en-US');
const button =
  'rounded-md px-3 py-1.5 text-sm hover:bg-neutral-500/10 focus-visible:outline-2';

export function StreamingDemo(props: Props) {
  const { flattenEmptyDirectories } = useTreesDevSettings();
  const params = useSearchParams();
  const bulk = params.get('bulk') === '1' && params.get('engine') === 'wasm';
  const installer = useRef<Installer | null>(null);
  const { preloadedData } = props;
  // Replay replaces Run. Keep the server installer with the parent so
  // it survives only while its source and flattening choice match.
  const prepare = useCallback(
    (host: PreviewHost) => {
      if (host.restartPreview != null) {
        installer.current = {
          source: preloadedData,
          flatten: flattenEmptyDirectories,
          mount: host.restartPreview,
        };
      }
      const cached = installer.current;
      if (
        host.publishTree == null &&
        cached?.source === preloadedData &&
        cached.flatten === flattenEmptyDirectories
      ) {
        // Declarative shadow DOM runs only on the first navigation. On
        // Replay reuse its markup and installer without evaluating scripts.
        const template = document.createElement('template');
        template.innerHTML = preloadedData.shadowHtml;
        for (const script of template.content.querySelectorAll('script'))
          script.remove();
        const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
        cached.mount();
        root.replaceChildren(template.content);
      }
    },
    [preloadedData, flattenEmptyDirectories]
  );
  const [attempt, setAttempt] = useState(0);
  return (
    <Run
      key={String(bulk) + String(flattenEmptyDirectories) + attempt}
      bulk={bulk}
      flattenEmptyDirectories={flattenEmptyDirectories}
      {...props}
      prepare={prepare}
      replay={() => setAttempt((n) => n + 1)}
    />
  );
}

function Run({
  seed,
  preloadedData,
  prepare,
  replay,
  bulk,
  flattenEmptyDirectories,
}: Props & {
  bulk: boolean;
  prepare: (host: PreviewHost) => void;
  replay: () => void;
  flattenEmptyDirectories: boolean;
}) {
  const input = useDemoInput(seed.paths);
  const { model } = useFileTree({
    ...streamOptions,
    icons: bulk ? 'minimal' : undefined,
    overscan: bulk ? 3 : undefined,
    ...input,
    flattenEmptyDirectories,
  });
  const previewHost = useRef<PreviewHost>(null);
  useLayoutEffect(() => {
    const host = previewHost.current;
    if (host == null) return;
    prepare(host);
    if (host.publishTree == null) model.render({ fileTreeContainer: host });
    return () => {
      host.cancelPreview?.();
      host.releaseWheel?.();
      model.unmount();
    };
  }, [model, prepare]);
  const [stats, setStats] = useState({
    mainThreadBuild: false,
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
    let mainThreadBuild = false;
    const estimatedVisibleRowCount = flattenEmptyDirectories
      ? seed.flattenedRows
      : seed.rows;
    const run = bulk
      ? model.loadCompactPaths(
          ({ signal }) => {
            mainThreadBuild = true;
            return compactAosp(seed, signal);
          },
          {
            version: 1,
            worker: {
              create: createCompactWorker,
              input: seed.compactRevision,
            },
            pathCount: seed.files,
            nodeCount: seed.rows,
            estimatedVisibleRowCount,
          }
        )
      : model.streamPaths(
          ({ signal }) =>
            streamAosp(seed, signal, (n) => {
              files = n;
            }),
          {
            after: seed.paths.at(-1),
            estimatedVisibleRowCount,
          }
        );
    // Sample the rendered gap once per frame. Keep the meter off the path
    // of individual commits and stop sampling on completion or unmount.
    function sample(now: number, done = false) {
      const gap =
        !done &&
        (
          model.getFileTreeContainer() ?? previewHost.current
        )?.shadowRoot?.querySelector('[data-file-tree-stream-gap]') != null;
      if (gap && waitingSince == null) {
        waits++;
        waitingSince = now;
      } else if (!gap && waitingSince != null) {
        waitMs += now - waitingSince;
        waitingSince = undefined;
      }
      if (done || now - last >= 120) {
        setStats({
          mainThreadBuild,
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
      const host = previewHost.current;
      if (result.status === 'complete' || host?.retainPreview?.(model) !== true)
        host?.publishTree?.(model);
      files = seed.paths.length + result.committed;
      if (result.status === 'cancelled')
        setError('Load cancelled to preserve local changes');
      if (result.status === 'error') setError(String(result.error));
      sample(performance.now(), true);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      run.cancel();
    };
  }, [model, seed, flattenEmptyDirectories, bulk]);

  // Exercise exactly the same range as a native scrollbar drag, including
  // positions the model cannot resolve to a path yet.
  function jump(fraction: number) {
    const pane = (
      model.getFileTreeContainer() ?? previewHost.current
    )?.shadowRoot?.querySelector('[data-file-tree-virtualized-scroll]');
    if (pane != null)
      pane.scrollTop = fraction * (pane.scrollHeight - pane.clientHeight);
  }

  const request = useRef<AbortController | null>(null);
  const [found, setFound] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  async function find(value: string) {
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    const start = performance.now();
    setFound('Searching…');
    try {
      const path = await model.findFirstFile(value, abort.signal);
      if (abort.signal.aborted) return;
      if (path != null) {
        for (
          let slash = path.indexOf('/');
          slash >= 0;
          slash = path.indexOf('/', slash + 1)
        ) {
          const folder = model.getItem(path.slice(0, slash + 1));
          if (folder != null && 'expand' in folder && !folder.isExpanded())
            folder.expand();
        }
        model.scrollToPath(path);
      }
      setFound(
        `${path ?? 'No matching file'} · ${Math.round(performance.now() - start)} ms`
      );
    } catch (error) {
      if (!abort.signal.aborted) setFound(String(error));
    }
  }

  const complete = stats.files === seed.files;
  return (
    <section className="mx-auto flex max-w-4xl flex-col gap-4">
      <header
        style={bulk ? { fontFamily: 'system-ui, sans-serif' } : undefined}
      >
        <h1 className="text-xl font-semibold tracking-tight">Streaming AOSP</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Scroll, select a file or fold a directory while the Android source
          tree loads. Jump ahead to see how quickly the listing catches up.
        </p>
        <p className="mt-2 text-sm">
          {bulk ? 'Compact bulk load' : 'Progressive stream'} ·{' '}
          <a
            className="underline"
            href={bulk ? '?engine=wasm' : '?engine=wasm&bulk=1'}
          >
            {bulk ? 'Try progressive commits' : 'Try compact Wasm load'}
          </a>
        </p>
      </header>
      <div className="bg-background overflow-hidden rounded-xl border border-[var(--color-border)]">
        <div
          className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--color-border)] px-2 py-1.5"
          style={bulk ? { fontFamily: 'system-ui, sans-serif' } : undefined}
        >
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
        {bulk ? (
          <file-tree-container
            ref={previewHost}
            data-stream-interactive="true"
            id={preloadedData.id}
            suppressHydrationWarning
            style={
              {
                height: 'clamp(320px, 64dvh, 820px)',
                '--trees-item-height': '24px',
                '--trees-density-override': 0.8,
              } as React.CSSProperties
            }
          >
            {typeof window === 'undefined' && (
              <template
                {...{ shadowrootmode: 'open' }}
                dangerouslySetInnerHTML={{ __html: preloadedData.shadowHtml }}
              />
            )}
          </file-tree-container>
        ) : (
          <FileTree
            model={model}
            preloadedData={preloadedData}
            style={{ height: 'clamp(320px, 64dvh, 820px)' }}
          />
        )}
        <div className="h-0.5 bg-neutral-500/10" aria-hidden="true">
          <div
            className="h-full origin-left bg-blue-500"
            style={{ transform: `scaleX(${stats.files / seed.files})` }}
          />
        </div>
        <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-3 text-sm tabular-nums">
          <span
            data-loaded={stats.files}
            data-elapsed-ms={Math.round(stats.elapsed)}
          >
            {number.format(stats.files)} / {number.format(seed.files)} files
          </span>
          <span className="text-muted-foreground">
            {error != null
              ? 'Stopped'
              : complete
                ? 'Loaded'
                : bulk
                  ? 'Building'
                  : 'Streaming'}{' '}
            · {(stats.elapsed / 1000).toFixed(1)} s
            {bulk &&
              complete &&
              (stats.mainThreadBuild
                ? ' · Main-thread index'
                : ' · Worker index')}
          </span>
          <span data-waits={stats.waits}>
            {stats.waits} viewport {stats.waits === 1 ? 'wait' : 'waits'} ·{' '}
            {number.format(Math.round(stats.waitMs))} ms
          </span>
        </div>
      </div>
      {bulk && (
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const path = new FormData(event.currentTarget).get('path');
            if (typeof path === 'string') void find(path);
          }}
        >
          <input
            name="path"
            required
            aria-label="File path contains"
            placeholder="File path contains"
            className="rounded-md border border-[var(--color-border)] px-3 py-1.5"
            onChange={() => {
              request.current?.abort();
              setFound('');
            }}
          />
          <button
            type="submit"
            className={button + ' disabled:opacity-50'}
            disabled={!complete}
          >
            Find first file
          </button>
          <output className="text-muted-foreground break-all">{found}</output>
        </form>
      )}
      {error != null && (
        <p role="alert" className="text-sm">
          {error}. Replay to try again.
        </p>
      )}
      <p className="text-muted-foreground text-xs leading-relaxed">
        All folders start open. The first {number.format(seed.paths.length)}{' '}
        files come with the page.{' '}
        {bulk
          ? 'A worker decompresses compact records and builds the index when shared memory is available. The preview stays interactive during verification.'
          : 'A worker decodes the download, and Trees adds up to 128 paths per main-thread commit.'}{' '}
        A wait counts each time unloaded rows enter the viewport.
      </p>
    </section>
  );
}
