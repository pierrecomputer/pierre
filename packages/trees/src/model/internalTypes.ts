import type { FileTreeIcons } from '../iconConfig';
import type { GitStatus } from '../publicTypes';
import type {
  FileTreeCompositionOptions,
  FileTreeLabels,
  FileTreePublicId,
  FileTreeRenderOptions,
  FileTreeRenderProps,
  FileTreeRowDecorationRenderer,
  FileTreeScrollOffset,
  FileTreeSearchBlurBehavior,
  FileTreeVisibleRow,
} from './publicTypes';

export type FileTreeControllerListener = (streamPage?: boolean) => void;

export interface FileTreeStickyRowCandidate {
  row: FileTreeVisibleRow;
  subtreeEndIndex: number;
}

export interface FileTreeScrollRequest {
  id: number;
  offset: FileTreeScrollOffset;
  visibleIndex: number;
}
export interface FileTreeSlotHost {
  clearSlotContent(slotName: string): void;
  setSlotContent(slotName: string, content: HTMLElement | null): void;
}

export interface FileTreeViewProps extends Omit<
  FileTreeRenderOptions,
  'initialVisibleRowCount'
> {
  composition?: FileTreeCompositionOptions;
  controller: import('./FileTreeController').FileTreeController;
  preview?: FileTreeRenderProps['preview'];
  estimatedVisibleRowCount?: number;
  directoriesWithGitChanges?: ReadonlySet<FileTreePublicId>;
  gitStatusByPath?: ReadonlyMap<FileTreePublicId, GitStatus>;
  ignoredGitDirectories?: ReadonlySet<FileTreePublicId>;
  icons?: FileTreeIcons;
  labels?: FileTreeLabels;
  // First-render viewport height in CSS pixels, used as the fallback when the
  // scroll element's clientHeight is still zero. The public option is
  // `initialVisibleRowCount` (rows); the resolver multiplies it by itemHeight
  // before passing the pixel value down here.
  initialViewportHeight?: number;
  instanceId?: string;
  // Server rendering only. Gets the focused folder's guide CSS so
  // preloadFileTree can put it in the shadow root's markup. In the browser it's
  // applied from a layout effect instead.
  onServerGuideStyleText?: (css: string) => void;
  renamingEnabled?: boolean;
  renderRowDecoration?: FileTreeRowDecorationRenderer;
  searchBlurBehavior?: FileTreeSearchBlurBehavior;
  searchEnabled?: boolean;
  searchFakeFocus?: boolean;
  slotHost?: FileTreeSlotHost;
}
