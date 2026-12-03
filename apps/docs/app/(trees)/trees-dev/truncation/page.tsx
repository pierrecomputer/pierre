import { TruncationDemoClient } from '../_demos/TruncationDemoClient';
import { pageMetadata } from '@/lib/page-metadata';

export const metadata = pageMetadata({
  title: 'Truncation demo — Pierre Trees',
  description:
    'Compare filename priorities and flattened path overflow at different widths, fonts, zoom levels and backgrounds.',
  path: '/trees-dev/truncation',
});

export default function TreesDevTruncationPage() {
  return <TruncationDemoClient />;
}
