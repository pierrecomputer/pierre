import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Only the repacked tarball has both private dependencies removed.
const pkgPath = resolve(import.meta.dir, '..', 'package.json');
const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
const privateStores = ['@pierre/path-store', '@pierre/path-store-wat'].filter(
  (name) => pkg.dependencies?.[name] != null
);

if (privateStores.length > 0) {
  console.error(
    `Direct publish is disabled for @pierre/trees. The manifest depends on ${privateStores.join(', ')}. Follow packages/trees/PUBLISHING.md to publish the repacked tarball.`
  );
  process.exit(1);
}
