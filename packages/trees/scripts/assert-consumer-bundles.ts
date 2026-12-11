// Bundle a consumer through the published entry point to catch accidental
// imports of the full sprite when the minimal condition is enabled.
for (const minimal of [false, true]) {
  const result = await Bun.build({
    entrypoints: ['icon-consumer.js'],
    files: {
      'icon-consumer.js': `
        import { FileTree } from '@pierre/trees';
        window.tree = new FileTree({ paths: [], icons: { set: 'none' } });
      `,
    },
    target: 'browser',
    conditions: minimal ? ['pierre-trees-minimal'] : [],
    minify: true,
  });
  const code = await result.outputs[0].text();
  if (code.includes('WebAssembly.Module') || code.includes('AGFzbQE')) {
    throw new Error('The default Trees entry point must stay Wasm-free');
  }
  if (
    !code.includes('file-tree-icon-chevron') ||
    /file-tree-builtin-[a-z]/.test(code) === minimal
  ) {
    throw new Error(
      `Unexpected icons in ${minimal ? 'minimal' : 'default'} Trees bundle`
    );
  }
}

// Preparing paths before the tree mounts must leave the store and UI out
// of the initial bundle.
const input = await Bun.build({
  entrypoints: ['input-consumer.js'],
  files: {
    'input-consumer.js': `
      export {
        compareFileTreeEntries,
        prepareFileTreeInput,
        preparePresortedFileTreeInput,
      } from '@pierre/trees/input';
    `,
  },
  target: 'browser',
  metafile: true,
});
for (const path of Object.keys(input.metafile!.inputs)) {
  if (
    /\/(render|path-store-wat)\//.test(path) ||
    /\/((static-)?store|builtInIcons|minimalIcons|web-components)\.js$/.test(
      path
    )
  ) {
    throw new Error(`Unexpected module in Trees input bundle: ${path}`);
  }
}

// A bare import must still register the custom element after tree shaking.
const registration = await Bun.build({
  entrypoints: ['register.js'],
  files: { 'register.js': "import '@pierre/trees/web-components'" },
  target: 'browser',
  minify: true,
});
if (!(await registration.outputs[0].text()).includes('customElements.define')) {
  throw new Error(
    'The web-components import lost its registration side effect'
  );
}

export {};
