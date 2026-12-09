import { preloadFileTree } from '@pierre/trees/ssr';

import { readSettingsCookies } from '../_components/readSettingsCookies';
import { StreamingDemo } from '../_demos/StreamingDemo';
import seed from '../_lib/aospSeed.json';
import { streamOptions } from '../_lib/aospStream';
import { createPresortedPreparedInput } from '../_lib/createPresortedPreparedInput';
import { pageMetadata } from '@/lib/page-metadata';

export const metadata = pageMetadata({
  title: 'Streaming AOSP — Pierre Trees',
  description: 'Scroll the Android source tree while the listing arrives.',
  path: '/trees-dev/streaming',
});

export default async function StreamingPage() {
  const { flattenEmptyDirectories } = await readSettingsCookies();
  const { id, shadowHtml } = preloadFileTree({
    ...streamOptions,
    flattenEmptyDirectories,
    id: 'trees-dev-stream',
    preparedInput: createPresortedPreparedInput(seed.paths),
  });
  return <StreamingDemo seed={seed} preloadedData={{ id, shadowHtml }} />;
}
