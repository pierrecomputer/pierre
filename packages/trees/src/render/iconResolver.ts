import {
  getBuiltInFileIconName,
  resolveBuiltInFileIconToken,
} from '../builtInIcons';
import {
  type FileTreeIcons,
  normalizeFileTreeIcons,
  type RemappedIcon,
} from '../iconConfig';
import type { SVGSpriteNames } from '../sprite';

export interface FileTreeResolvedIcon {
  height?: number;
  name: string;
  remappedFrom?: string;
  token?: string;
  viewBox?: string;
  width?: number;
}

const normalizeIconRuleKey = (value: string): string =>
  value.trim().toLowerCase();

const getBaseFileName = (path: string): string =>
  path.slice(path.lastIndexOf('/') + 1);

// Check compound extensions first, without splitting and rejoining the name
// for every suffix of every file scrolling into view.
function getExtensionCandidates(lowerFileName: string): string[] {
  const candidates: string[] = [];
  let dot = lowerFileName.indexOf('.');
  while (dot !== -1) {
    candidates.push(lowerFileName.slice(dot + 1));
    dot = lowerFileName.indexOf('.', dot + 1);
  }
  return candidates;
}

function remapEntryToIcon(
  entry: RemappedIcon,
  remappedFrom: SVGSpriteNames | 'file-tree-icon-folder'
): FileTreeResolvedIcon {
  if (typeof entry === 'string') {
    return { name: entry, remappedFrom };
  }

  return { ...entry, remappedFrom };
}

/** Resolve file overrides before built-in artwork and folder glyphs before chevrons. */
export function createFileTreeIconResolver(icons?: FileTreeIcons): {
  resolveIcon: (
    name: SVGSpriteNames,
    filePath?: string,
    isExpanded?: boolean
  ) => FileTreeResolvedIcon;
} {
  const normalizedIcons = normalizeFileTreeIcons(icons);
  const iconRemap = normalizedIcons.remap;
  const iconByFolderName = new Map(
    Object.entries(normalizedIcons.byFolderName ?? {}).map(
      ([name, icon]) => [name.toLowerCase(), icon] as const
    )
  );
  const iconByPath = new Map<string, RemappedIcon>(
    Object.entries(normalizedIcons.byPath ?? {})
  );
  const iconByFileName = new Map<string, RemappedIcon>();
  for (const [fileName, icon] of Object.entries(
    normalizedIcons.byFileName ?? {}
  )) {
    iconByFileName.set(fileName.toLowerCase(), icon);
  }

  const iconByFileExtension = new Map<string, RemappedIcon>();
  for (const [extension, icon] of Object.entries(
    normalizedIcons.byFileExtension ?? {}
  )) {
    iconByFileExtension.set(normalizeIconRuleKey(extension), icon);
  }

  const iconByFileNameContains = Object.entries(
    normalizedIcons.byFileNameContains ?? {}
  ).map(([needle, icon]): [string, RemappedIcon] => [
    needle.toLowerCase(),
    icon,
  ]);

  const resolveIcon = (
    name: SVGSpriteNames,
    filePath?: string,
    isExpanded?: boolean
  ): FileTreeResolvedIcon => {
    if (name === 'file-tree-icon-chevron' && filePath != null) {
      let folder = normalizedIcons.folder;
      if (iconByFolderName.size > 0) {
        const path = filePath.endsWith('/') ? filePath.slice(0, -1) : filePath;
        folder =
          iconByFolderName.get(getBaseFileName(path).toLowerCase()) ?? folder;
      }
      if (folder != null) {
        const icon =
          typeof folder === 'object' && 'open' in folder
            ? isExpanded === true
              ? folder.open
              : folder.closed
            : folder;
        // A folder glyph should not inherit the chevron's rotation.
        return remapEntryToIcon(icon, 'file-tree-icon-folder');
      }
    }
    if (name === 'file-tree-icon-file' && filePath != null) {
      const pathEntry = iconByPath.get(filePath);
      if (pathEntry != null) {
        return remapEntryToIcon(pathEntry, name);
      }

      const fileName = getBaseFileName(filePath);
      const lowerFileName = fileName.toLowerCase();
      const fileNameEntry = iconByFileName.get(lowerFileName);
      if (fileNameEntry != null) {
        return remapEntryToIcon(fileNameEntry, name);
      }

      for (const [needle, matchEntry] of iconByFileNameContains) {
        if (lowerFileName.includes(needle)) {
          return remapEntryToIcon(matchEntry, name);
        }
      }

      const extensionCandidates = getExtensionCandidates(lowerFileName);
      for (const extension of extensionCandidates) {
        const extensionEntry = iconByFileExtension.get(extension);
        if (extensionEntry != null) {
          return remapEntryToIcon(extensionEntry, name);
        }
      }

      const builtInToken = resolveBuiltInFileIconToken(
        normalizedIcons.set,
        lowerFileName,
        extensionCandidates
      );
      if (builtInToken != null && normalizedIcons.set !== 'none') {
        // When the resolved token is the generic 'default' fallback, let the
        // user's remap['file-tree-icon-file'] win — that slot is explicitly
        // meant to override the generic file placeholder.
        if (builtInToken === 'default') {
          const remappedEntry = iconRemap?.[name];
          if (remappedEntry != null) {
            return remapEntryToIcon(remappedEntry, name);
          }
        }
        return {
          name: getBuiltInFileIconName(builtInToken),
          remappedFrom: name,
          token: builtInToken,
        };
      }
    }

    const remappedEntry = iconRemap?.[name];
    if (remappedEntry == null) {
      return { name };
    }

    return remapEntryToIcon(remappedEntry, name);
  };

  return { resolveIcon };
}
