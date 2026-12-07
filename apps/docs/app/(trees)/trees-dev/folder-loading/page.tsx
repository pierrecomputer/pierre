import { FolderLoadingDemo } from '../_demos/FolderLoadingDemo';
import { pageMetadata } from '@/lib/page-metadata';

export const metadata = pageMetadata({
  title: 'Folder loading — Pierre Trees',
  description: 'Navigate a partial folder listing and retry a failed page.',
  path: '/trees-dev/folder-loading',
});

export default function FolderLoadingPage() {
  return <FolderLoadingDemo />;
}
