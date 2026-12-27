import autoprefixer from 'autoprefixer';
import postcss from 'postcss';
import { defineConfig, type UserConfig } from 'tsdown';

const config: UserConfig[] = defineConfig([
  {
    // Inline modules that reference the private stores so their types stay
    // out of the published declarations.
    entry: [
      'src/**/*.ts',
      'src/**/*.tsx',
      '!src/model/engine.ts',
      '!src/model/childLoads.ts',
      '!src/model/expandLoader.ts',
      '!src/model/pathStream.ts',
      '!src/model/readyCommits.ts',
    ],
    loader: {
      '.css': 'text',
    },
    tsconfig: './tsconfig.json',
    clean: true,
    dts: {
      sourcemap: true,
      tsgo: true,
    },
    unbundle: true,
    platform: 'neutral',
    deps: {
      alwaysBundle: [
        '@pierre/path-store',
        '@pierre/path-store-wat',
        '@pierre/path-store-wat/shared',
        '@pierre/theming',
      ],
    },
    plugins: [
      {
        // Defer this choice to the consumer's resolver. Keep source imports
        // relative so local tests and typechecking work before the first build.
        name: 'trees-icon-condition',
        resolveId(source, importer) {
          if (
            importer != null &&
            !importer.endsWith('.d.ts') &&
            (source === './builtInIcons' || source === '../builtInIcons')
          ) {
            return { id: '#trees-icons', external: true };
          }
          return null;
        },
      },
      {
        name: 'postcss-autoprefixer',
        async transform(code, id) {
          if (!id.endsWith('.css')) return;

          const result = await postcss([autoprefixer]).process(code, {
            from: id,
            map: false,
          });

          return {
            code: result.css,
            map: null,
          };
        },
      },
    ],
  },
]);

export default config;
