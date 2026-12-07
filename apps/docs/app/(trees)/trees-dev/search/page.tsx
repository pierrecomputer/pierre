import {
  preloadFileTree,
  serializeFileTreeSsrPayload,
} from '@pierre/trees/ssr';
import type { FileTreePathOptions } from '@trees/_lib/fileTreePathOptions';

import { readSettingsCookies } from '../_components/readSettingsCookies';
import { SearchDemoClient } from '../_demos/SearchDemoClient';
import { createPresortedPreparedInput } from '../_lib/createPresortedPreparedInput';
import { sharedDemoPaths, sharedInitialExpandedPaths } from '../demo-data';
import { pageMetadata } from '@/lib/page-metadata';

export const metadata = pageMetadata({
  title: 'Search modes demo — Pierre Trees',
  description:
    'Compare the @pierre/trees search modes: expand-matches, collapse-non-matches, and hide-non-matches, each running on the same tree.',
  path: '/trees-dev/search',
});

function getPayload(options: Omit<FileTreePathOptions, 'id'>, id: string) {
  return preloadFileTree({
    ...options,
    paths: undefined,
    preparedInput: createPresortedPreparedInput(options.paths),
    id,
  });
}

export default async function TreesDevSearchPage() {
  const { flattenEmptyDirectories } = await readSettingsCookies();
  const sharedOptions: Omit<
    FileTreePathOptions,
    'fileTreeSearchMode' | 'id' | 'initialSearchQuery' | 'search'
  > = {
    flattenEmptyDirectories,
    initialExpandedPaths: sharedInitialExpandedPaths,
    paths: sharedDemoPaths,
    initialVisibleRowCount: 260 / 30,
  };

  const expandPayload = getPayload(
    {
      ...sharedOptions,
      fileTreeSearchMode: 'expand-matches',
      search: true,
    },
    'trees-search-expand'
  );
  const collapsePayload = getPayload(
    {
      ...sharedOptions,
      fileTreeSearchMode: 'collapse-non-matches',
      search: true,
    },
    'trees-search-collapse'
  );
  const hidePayload = getPayload(
    {
      ...sharedOptions,
      fileTreeSearchMode: 'hide-non-matches',
      search: true,
    },
    'trees-search-hide'
  );
  const hiddenPayload = getPayload(
    {
      ...sharedOptions,
      fileTreeSearchMode: 'hide-non-matches',
      search: false,
    },
    'trees-search-hidden'
  );

  return (
    <SearchDemoClient
      collapseHtml={serializeFileTreeSsrPayload(collapsePayload, 'dom')}
      expandHtml={serializeFileTreeSsrPayload(expandPayload, 'dom')}
      hideHtml={serializeFileTreeSsrPayload(hidePayload, 'dom')}
      hiddenHtml={serializeFileTreeSsrPayload(hiddenPayload, 'dom')}
      sharedOptions={sharedOptions}
    />
  );
}
