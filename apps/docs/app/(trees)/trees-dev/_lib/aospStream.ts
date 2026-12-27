export const streamOptions = {
  initialExpansion: 'open',
  initialVisibleRowCount: 32,
  density: 'compact',
  itemHeight: 24,
  stickyFolders: true,
  labels: { folderLoading: 'Loading files at this position…' },
} as const;

export interface AospSeed {
  paths: string[];
  files: number;
  compactRevision: string;
  rows: number;
  flattenedRows: number;
}
