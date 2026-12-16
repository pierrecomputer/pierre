import { preloadFileTree } from '@pierre/trees/ssr';

import { readSettingsCookies } from '../_components/readSettingsCookies';
import { StreamingDemo } from '../_demos/StreamingDemo';
import preview from '../_lib/aospPreviewRows.json';
import seed from '../_lib/aospSeed.json';
import { streamOptions } from '../_lib/aospStream';
import { createPresortedPreparedInput } from '../_lib/createPresortedPreparedInput';
import { startPreview, startWheel } from '../_lib/earlyTree';
import { pageMetadata } from '@/lib/page-metadata';

export const metadata = pageMetadata({
  title: 'Streaming AOSP — Pierre Trees',
  description: 'Scroll the Android source tree while the listing arrives.',
  path: '/trees-dev/streaming',
});

// This page has a fixed seed and two cookie-controlled variants. Cache
// only their public markup, never a user's live controller or selection.
const previews = new Map<boolean, { id: string; shadowHtml: string }>();
function markup(compact: boolean, flattenEmptyDirectories: boolean) {
  const cached = previews.get(flattenEmptyDirectories);
  if (compact && cached != null) return cached;
  const { id, shadowHtml } = preloadFileTree({
    ...streamOptions,
    // Compact rows use CSS glyphs and do not need per-extension SVGs.
    // The live tree installs its own icon set on publication.
    icons: compact ? 'minimal' : undefined,
    overscan: compact ? 3 : undefined,
    flattenEmptyDirectories,
    id: 'trees-dev-stream',
    preparedInput: createPresortedPreparedInput(seed.paths),
  });
  if (!compact) return { id, shadowHtml };
  const rows = flattenEmptyDirectories ? preview.flat : preview.nested;
  const count = flattenEmptyDirectories ? seed.flattenedRows : seed.rows;
  // Keep a short, independent initial script on the critical path. The
  // rest of the projection can arrive after buttons are already usable.
  const literal = (v: unknown) => JSON.stringify(v).replaceAll('<', '\\u003c');
  const openings: string[] =
    typeof rows === 'string' ? rows.split('\x7f') : rows;
  const initial = 2048;
  const encode = (a: string[]) =>
    a.some((s) => s.includes('\x7f')) ? a : a.join('\x7f');
  const args = literal([
    id,
    encode(openings.slice(0, initial)),
    streamOptions.itemHeight,
    count,
  ]);
  const more = literal([
    encode(openings.slice(initial)),
    flattenEmptyDirectories ? preview.next.flat : preview.next.nested,
    flattenEmptyDirectories ? preview.third.flat : preview.third.nested,
  ]);
  const bootstrap = `<script>(${startPreview.toString()})(...${args},${startWheel.toString()})</script>`;
  const tail = `<script>document.getElementById(${literal(id)})?.extendPreview?.(${more})</script>`;
  const data = { id, shadowHtml: bootstrap + shadowHtml + tail };
  previews.set(flattenEmptyDirectories, data);
  return data;
}

export default async function StreamingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const compact = params.engine === 'wasm' && params.bulk === '1';
  const { flattenEmptyDirectories } = await readSettingsCookies();
  const preloadedData = markup(compact, flattenEmptyDirectories);
  return <StreamingDemo seed={seed} preloadedData={preloadedData} />;
}
