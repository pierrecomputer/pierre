#!/usr/bin/env bun
// Produces the artifacts the trees-dev demo needs to serve the AOSP
// workload without loading the full 141 MB fixture inside the Vercel function:
//
//   1. aospPreview.ts — a small, sorted array of paths baked into the server
//      bundle so the SSR pass can render a representative viewport without
//      allocating the full path list.
//   2. aosp-files.json.gz — gzip-compressed sorted paths served as a public
//      static asset; the client fetches it, decompresses via
//      DecompressionStream, and upgrades the tree in place.
//   3. aospSeed.json — initial paths and visible row count for streaming.
//
// Run from the repo root: `bun apps/docs/scripts/generateAospArtifacts.ts`.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { encodePreorder } from '../../../packages/path-store-wat/lib/encodeCompact';
import { preparePaths as sortCanonicalPaths } from '../../../packages/path-store/src/builder';
import { PathStore } from '../../../packages/path-store/src/store';
import { AOSP_PAGE_SIZE } from '../app/(trees)/trees-dev/_lib/aospPages';
import { COMPACT_PAGE_BYTES } from '../app/(trees)/trees-dev/_lib/compactPages';

const PREVIEW_PATH_COUNT = 100;
const repoRoot = resolvePath(import.meta.dirname, '../../..');
const sourcePath = resolvePath(
  repoRoot,
  'packages/tree-test-data/aosp-files.json'
);
const previewOutputPath = resolvePath(
  repoRoot,
  'apps/docs/app/(trees)/trees-dev/_lib/aospPreview.ts'
);
const gzOutputDir = resolvePath(repoRoot, 'apps/docs/public/trees-dev');
const gzOutputPath = resolvePath(gzOutputDir, 'aosp-files.json.gz');

// Matches deriveExpandedPaths in workloadLoader.ts, but we precompute at
// artifact-build time so the client can simply read the result out of the gzip
// payload instead of walking 1.5 M paths after decompression.
function deriveAllExpandedPaths(paths: readonly string[]): string[] {
  const folders = new Set<string>();

  for (const path of paths) {
    const isDirectory = path.endsWith('/');
    const normalizedPath = isDirectory ? path.slice(0, -1) : path;
    if (normalizedPath.length === 0) {
      continue;
    }

    let searchIndex = normalizedPath.indexOf('/');
    const limit = isDirectory
      ? normalizedPath.length
      : normalizedPath.lastIndexOf('/');

    while (searchIndex >= 0 && searchIndex <= limit) {
      folders.add(normalizedPath.slice(0, searchIndex));
      searchIndex = normalizedPath.indexOf('/', searchIndex + 1);
    }

    if (isDirectory) {
      folders.add(normalizedPath);
    }
  }

  return [...folders];
}

// Hash fixed uncompressed pages so the worker can check the revision
// without keeping the download or relying on gzip chunk boundaries.
function compactRevision(paths: readonly string[]): string {
  const bytes = encodePreorder(paths);
  const revision = createHash('sha256');
  for (let i = 0; i < bytes.length; i += COMPACT_PAGE_BYTES)
    revision.update(
      createHash('sha256')
        .update(bytes.subarray(i, i + COMPACT_PAGE_BYTES))
        .digest()
    );
  writeFileSync(
    resolvePath(gzOutputDir, 'aosp-compact.gz'),
    gzipSync(bytes, { level: 6 })
  );
  return revision.digest('hex');
}

const seedPath = resolvePath(
  repoRoot,
  'apps/docs/app/(trees)/trees-dev/_lib/aospSeed.json'
);
// The interactive preview needs the row order before the model and the
// network are ready. Each record stores the visible depth and just the
// part of the path below its visible parent, including flattened chains.
function projectPreview(paths: readonly string[], files: number) {
  const prefix = paths.slice(0, files);
  const limit = prefix.length;
  const last = prefix.at(-1) ?? '';
  // When the cut passes through a single-child directory chain, siblings
  // after the boundary can change which visible ancestors are flattened.
  // Add one witness from the next sibling at each level of the right edge
  // for projection only. Child subtrees are contiguous in presorted input.
  for (
    let slash = last.lastIndexOf('/');
    slash > 0;
    slash = last.lastIndexOf('/', slash - 1)
  ) {
    const directory = last.slice(0, slash + 1);
    let start = limit;
    let end = paths.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (paths[mid].startsWith(directory)) start = mid + 1;
      else end = mid;
    }
    const path = paths[start];
    const parent = last.slice(0, last.lastIndexOf('/', slash - 1) + 1);
    if (path != null && parent !== '' && path.startsWith(parent))
      prefix.push(path);
  }
  const rows = (flattenEmptyDirectories: boolean) => {
    const view = new PathStore({
      paths: prefix,
      presorted: true,
      initialExpansion: 'open',
      flattenEmptyDirectories,
    });
    const parents = [''];
    if (limit === 0) return [];
    const end = view.getVisibleIndex(last, true);
    if (end == null) throw new Error('Missing final preview path');
    return view.getVisibleSlice(0, end).map((row) => {
      parents[row.depth + 1] = row.path;
      return (
        String.fromCharCode(64 + row.depth) +
        row.path.slice(parents[row.depth].length)
      );
    });
  };
  // A single delimiter keeps the generated artifact compact. Preserve
  // arbitrary data by falling back to arrays on a delimiter collision.
  const encode = (a: string[]) =>
    a.some((s) => s.includes('\x7f')) ? a : a.join('\x7f');
  return { flat: encode(rows(true)), nested: encode(rows(false)) };
}

function previewRows(paths: readonly string[]) {
  const size = AOSP_PAGE_SIZE * 3;
  const first = projectPreview(paths, size);
  // If the prefix is wholly inside one root directory, collapsing it
  // reveals that directory's sibling. Encode that window independently,
  // without presenting it as a continuation of an incomplete prefix.
  function afterRoot(list: readonly string[], limit: number) {
    const slash = list[0]?.indexOf('/') ?? -1;
    if (slash < 0) return [];
    const root = list[0].slice(0, slash + 1);
    if (!list[limit]?.startsWith(root)) return [];
    const sibling = list.findIndex((path) => !path.startsWith(root));
    return sibling < 0 ? [] : list.slice(sibling);
  }
  const remaining = afterRoot(paths, size);
  const nextSize = AOSP_PAGE_SIZE * 2;
  const next = projectPreview(remaining, nextSize);
  const third = projectPreview(afterRoot(remaining, nextSize), nextSize);
  writeFileSync(
    resolvePath(
      repoRoot,
      'apps/docs/app/(trees)/trees-dev/_lib/aospPreviewRows.json'
    ),
    JSON.stringify({ ...first, next, third }) + '\n'
  );
}

// Reuse the hydrated listing when the original raw fixture is unavailable.
if (
  process.argv.includes('--compact-only') ||
  process.argv.includes('--preview-only')
) {
  const { paths } = JSON.parse(
    gunzipSync(readFileSync(gzOutputPath)).toString()
  );
  const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
  previewRows(paths);
  if (process.argv.includes('--preview-only')) process.exit(0);
  seed.compactRevision = compactRevision(paths);
  writeFileSync(seedPath, JSON.stringify(seed, null, 2) + '\n');
  process.exit(0);
}

console.log(`[aosp] reading ${sourcePath}`);
const rawPaths = JSON.parse(readFileSync(sourcePath, 'utf8')) as string[];
console.log(`[aosp] sorting ${rawPaths.length.toLocaleString()} paths`);
const sortedPaths = sortCanonicalPaths(rawPaths);
console.log(`[aosp] deriving fully-expanded path set`);
const allExpandedPaths = deriveAllExpandedPaths(sortedPaths);
console.log(
  `[aosp] fully-expanded set has ${allExpandedPaths.length.toLocaleString()} folders`
);

console.log(`[aosp] writing preview (${String(PREVIEW_PATH_COUNT)} paths)`);
const preview = sortedPaths.slice(0, PREVIEW_PATH_COUNT);
const previewAllExpanded = deriveAllExpandedPaths(preview);
const previewContent = `// Generated by apps/docs/scripts/generateAospArtifacts.ts. Do not edit by hand.
// This small, sorted slice of the AOSP path list is baked into the server bundle
// so the trees-dev demo can server-render a representative viewport without
// allocating the full fixture inside a Vercel function.
export const AOSP_PREVIEW_PATHS: readonly string[] = ${JSON.stringify(preview, null, 2)};
export const AOSP_PREVIEW_ALL_EXPANDED_PATHS: readonly string[] = ${JSON.stringify(previewAllExpanded, null, 2)};
export const AOSP_TOTAL_PATH_COUNT = ${String(sortedPaths.length)};
`;
writeFileSync(previewOutputPath, previewContent, 'utf8');
console.log(`[aosp] preview → ${previewOutputPath}`);

console.log('[aosp] gzipping full sorted path list + expansion set');
const payload = { paths: sortedPaths, allExpandedPaths };
const fullJson = JSON.stringify(payload);
const gz = gzipSync(fullJson, { level: 9 });
mkdirSync(gzOutputDir, { recursive: true });
writeFileSync(gzOutputPath, gz);
console.log(
  `[aosp] gzip → ${gzOutputPath} (${(gz.byteLength / 1024 / 1024).toFixed(1)} MB, from ${(fullJson.length / 1024 / 1024).toFixed(1)} MB)`
);

// The streaming demo renders a longer prefix and reserves the scroll range
// of the default expansion before requesting any of the public asset.
previewRows(sortedPaths);
const rows = sortedPaths.length + allExpandedPaths.length;
const flattenedRows = new PathStore({
  paths: sortedPaths,
  presorted: true,
  initialExpansion: 'open',
  flattenEmptyDirectories: true,
}).getVisibleCount();
writeFileSync(
  resolvePath(repoRoot, 'apps/docs/app/(trees)/trees-dev/_lib/aospSeed.json'),
  JSON.stringify(
    {
      files: sortedPaths.length,
      rows,
      flattenedRows,
      paths: sortedPaths.slice(0, AOSP_PAGE_SIZE),
      compactRevision: compactRevision(sortedPaths),
    },
    null,
    2
  ) + '\n'
);
