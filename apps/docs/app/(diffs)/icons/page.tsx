import {
  IconArrowUpRight,
  IconBrandCursor,
  IconBrandVsCode,
} from '@pierre/icons';
import agentsIcon from '@pierre/vscode-icons/icons/agents.svg';
import astroIcon from '@pierre/vscode-icons/icons/astro.svg';
import babelIcon from '@pierre/vscode-icons/icons/babel.svg';
import bashDuoIcon from '@pierre/vscode-icons/icons/bash-duo.svg';
import biomeIcon from '@pierre/vscode-icons/icons/biome.svg';
import bootstrapDuoIcon from '@pierre/vscode-icons/icons/bootstrap-duo.svg';
import bracesIcon from '@pierre/vscode-icons/icons/braces.svg';
import browserslistDuoIcon from '@pierre/vscode-icons/icons/browserslist-duo.svg';
import bunDuoIcon from '@pierre/vscode-icons/icons/bun-duo.svg';
import claudeIcon from '@pierre/vscode-icons/icons/claude.svg';
import dockerIcon from '@pierre/vscode-icons/icons/docker.svg';
import drizzleIcon from '@pierre/vscode-icons/icons/drizzle.svg';
import eslintIcon from '@pierre/vscode-icons/icons/eslint.svg';
import fileDuoIcon from '@pierre/vscode-icons/icons/file-duo.svg';
import fileSymlinkDuoIcon from '@pierre/vscode-icons/icons/file-symlink-duo.svg';
import fileTableDuoIcon from '@pierre/vscode-icons/icons/file-table-duo.svg';
import fileTextDuoIcon from '@pierre/vscode-icons/icons/file-text-duo.svg';
import fileZipDuoIcon from '@pierre/vscode-icons/icons/file-zip-duo.svg';
import folderDuoIcon from '@pierre/vscode-icons/icons/folder-duo.svg';
import folderOpenDuoIcon from '@pierre/vscode-icons/icons/folder-open-duo.svg';
import fontIcon from '@pierre/vscode-icons/icons/font.svg';
import gitIcon from '@pierre/vscode-icons/icons/git.svg';
import graphqlIcon from '@pierre/vscode-icons/icons/graphql.svg';
import imageDuoIcon from '@pierre/vscode-icons/icons/image-duo.svg';
import langCIcon from '@pierre/vscode-icons/icons/lang-c.svg';
import langcppGlyph from '@pierre/vscode-icons/icons/lang-cpp.svg';
import langcsharpGlyph from '@pierre/vscode-icons/icons/lang-csharp.svg';
import langCssDuoIcon from '@pierre/vscode-icons/icons/lang-css-duo.svg';
import langelixirGlyph from '@pierre/vscode-icons/icons/lang-elixir.svg';
import langGoIcon from '@pierre/vscode-icons/icons/lang-go.svg';
import langHtmlDuoIcon from '@pierre/vscode-icons/icons/lang-html-duo.svg';
import langJavascriptDuoIcon from '@pierre/vscode-icons/icons/lang-javascript-duo.svg';
import langjavascripttestduoGlyph from '@pierre/vscode-icons/icons/lang-javascript-test-duo.svg';
import langkotlinGlyph from '@pierre/vscode-icons/icons/lang-kotlin.svg';
import langMarkdownIcon from '@pierre/vscode-icons/icons/lang-markdown.svg';
import langobjcGlyph from '@pierre/vscode-icons/icons/lang-objc.svg';
import langPythonIcon from '@pierre/vscode-icons/icons/lang-python.svg';
import langRubyIcon from '@pierre/vscode-icons/icons/lang-ruby.svg';
import langRustIcon from '@pierre/vscode-icons/icons/lang-rust.svg';
import langSwiftIcon from '@pierre/vscode-icons/icons/lang-swift.svg';
import langTypescriptDuoIcon from '@pierre/vscode-icons/icons/lang-typescript-duo.svg';
import langtypescripttestduoGlyph from '@pierre/vscode-icons/icons/lang-typescript-test-duo.svg';
import mcpIcon from '@pierre/vscode-icons/icons/mcp.svg';
import miseIcon from '@pierre/vscode-icons/icons/mise.svg';
import nextjsIcon from '@pierre/vscode-icons/icons/nextjs.svg';
import npmIcon from '@pierre/vscode-icons/icons/npm.svg';
import nuxtIcon from '@pierre/vscode-icons/icons/nuxt.svg';
import oxcIcon from '@pierre/vscode-icons/icons/oxc.svg';
import pnpmGlyph from '@pierre/vscode-icons/icons/pnpm.svg';
import postcssIcon from '@pierre/vscode-icons/icons/postcss.svg';
import prettierIcon from '@pierre/vscode-icons/icons/prettier.svg';
import prismalegacyGlyph from '@pierre/vscode-icons/icons/prisma-legacy.svg';
import prismaIcon from '@pierre/vscode-icons/icons/prisma.svg';
import reactIcon from '@pierre/vscode-icons/icons/react.svg';
import rolldownGlyph from '@pierre/vscode-icons/icons/rolldown.svg';
import sassIcon from '@pierre/vscode-icons/icons/sass.svg';
import serverDuoIcon from '@pierre/vscode-icons/icons/server-duo.svg';
import stylelintIcon from '@pierre/vscode-icons/icons/stylelint.svg';
import svelteIcon from '@pierre/vscode-icons/icons/svelte.svg';
import svgDuoIcon from '@pierre/vscode-icons/icons/svg-2.svg';
import svgoIcon from '@pierre/vscode-icons/icons/svgo.svg';
import tailwindIcon from '@pierre/vscode-icons/icons/tailwind.svg';
import terraformIcon from '@pierre/vscode-icons/icons/terraform.svg';
import vercelIcon from '@pierre/vscode-icons/icons/vercel.svg';
import viteIcon from '@pierre/vscode-icons/icons/vite.svg';
import vitestGlyph from '@pierre/vscode-icons/icons/vitest.svg';
import vscodeIcon from '@pierre/vscode-icons/icons/vscode.svg';
import vueIcon from '@pierre/vscode-icons/icons/vue.svg';
import wasmDuoIcon from '@pierre/vscode-icons/icons/wasm-duo.svg';
import webpackIcon from '@pierre/vscode-icons/icons/webpack.svg';
import ymlIcon from '@pierre/vscode-icons/icons/yml.svg';
import zigIcon from '@pierre/vscode-icons/icons/zig.svg';
import type { Metadata } from 'next';
import Link from 'next/link';

import Footer from '@/components/Footer';
import { Header } from '@/components/Header';
import { PierreCompanySection } from '@/components/PierreCompanySection';
import { Button } from '@/components/ui/button';
import { pageMetadata } from '@/lib/page-metadata';

// Standalone variants live in the source tree for the 0.0.14 release.
function standalone(file: string) {
  return (
    'https://raw.githubusercontent.com/pierrecomputer/vscode-icons/ef79f2398ece83496051ab0644fe3a61cce2f5f6/svgs/' +
    file
  );
}

const icons = [
  { source: rolldownGlyph, label: 'Rolldown', color: '#d5512f' },
  { source: vitestGlyph, label: 'Vitest', color: '#199f43' },
  { source: pnpmGlyph, label: 'pnpm', color: '#d47628' },
  { source: prismalegacyGlyph, label: 'Prisma Legacy', color: '#693acf' },
  { source: langkotlinGlyph, label: 'Kotlin', color: '#d32a61' },
  { source: langelixirGlyph, label: 'Elixir', color: '#a631be' },
  { source: langobjcGlyph, label: 'Objective-C', color: '#d5512f' },
  { source: langcsharpGlyph, label: 'C#', color: '#a631be' },
  { source: langcppGlyph, label: 'C++', color: '#1a85d4' },
  {
    source: langtypescripttestduoGlyph,
    label: 'TypeScript Test',
    color: '#d52c36',
  },
  {
    source: langjavascripttestduoGlyph,
    label: 'JavaScript Test',
    color: '#d52c36',
  },
  { source: standalone('bash.svg'), label: 'Bash', color: '#199f43' },
  { source: bashDuoIcon, label: 'Bash Duo', color: '#199f43' },
  { source: langCIcon, label: 'C', color: '#1a85d4' },
  { source: standalone('lang-css.svg'), label: 'CSS', color: '#693acf' },
  { source: langCssDuoIcon, label: 'CSS Duo', color: '#693acf' },
  { source: standalone('css.svg'), label: 'CSS Classic', color: '#693acf' },
  { source: langGoIcon, label: 'Go', color: '#1ca1c7' },
  { source: standalone('lang-html.svg'), label: 'HTML', color: '#d47628' },
  { source: langHtmlDuoIcon, label: 'HTML Duo', color: '#d47628' },
  { source: standalone('lang-html5.svg'), label: 'HTML5', color: '#d5512f' },
  {
    source: standalone('lang-html5-duo.svg'),
    label: 'HTML5 Duo',
    color: '#d5512f',
  },
  { source: standalone('html.svg'), label: 'HTML Classic', color: '#d47628' },
  {
    source: standalone('lang-javascript.svg'),
    label: 'JavaScript',
    color: '#d5a910',
  },
  {
    source: langJavascriptDuoIcon,
    label: 'JavaScript Duo',
    color: '#d5a910',
  },
  {
    source: standalone('javascript.svg'),
    label: 'JavaScript Classic',
    color: '#d5a910',
  },
  { source: langMarkdownIcon, label: 'Markdown', color: '#6c6c71' },
  {
    source: standalone('markdown.svg'),
    label: 'Markdown Classic',
    color: '#6c6c71',
  },
  { source: langPythonIcon, label: 'Python', color: '#1a85d4' },
  { source: langRubyIcon, label: 'Ruby', color: '#d52c36' },
  { source: langRustIcon, label: 'Rust', color: '#d47628' },
  { source: langSwiftIcon, label: 'Swift', color: '#d47628' },
  {
    source: standalone('lang-typescript.svg'),
    label: 'TypeScript',
    color: '#1a85d4',
  },
  {
    source: langTypescriptDuoIcon,
    label: 'TypeScript Duo',
    color: '#1a85d4',
  },
  {
    source: standalone('typescript.svg'),
    label: 'TypeScript Classic',
    color: '#1a85d4',
  },
  { source: ymlIcon, label: 'YAML', color: '#d52c36' },
  { source: zigIcon, label: 'Zig', color: '#d47628' },
  { source: agentsIcon, label: 'Agents', color: '#84848a' },
  { source: astroIcon, label: 'Astro', color: '#a631be' },
  { source: standalone('bootstrap.svg'), label: 'Bootstrap', color: '#693acf' },
  {
    source: bootstrapDuoIcon,
    label: 'Bootstrap Duo',
    color: '#693acf',
  },
  { source: miseIcon, label: 'Mise', color: '#a631be' },
  { source: nextjsIcon, label: 'Next.js', color: '#6c6c71' },
  { source: prismaIcon, label: 'Prisma', color: '#1ca1c7' },
  { source: reactIcon, label: 'React', color: '#1ca1c7' },
  { source: sassIcon, label: 'Sass', color: '#d32a61' },
  { source: svelteIcon, label: 'Svelte', color: '#d52c36' },
  { source: tailwindIcon, label: 'Tailwind CSS', color: '#1ca1c7' },
  { source: vueIcon, label: 'Vue', color: '#199f43' },
  { source: babelIcon, label: 'Babel', color: '#d5a910' },
  { source: biomeIcon, label: 'Biome', color: '#1a85d4' },
  {
    source: browserslistDuoIcon,
    label: 'Browserslist Duo',
    color: '#d5a910',
  },
  { source: standalone('bun.svg'), label: 'Bun', color: '#956b4f' },
  { source: bunDuoIcon, label: 'Bun Duo', color: '#956b4f' },
  { source: claudeIcon, label: 'Claude', color: '#d47628' },
  { source: dockerIcon, label: 'Docker', color: '#1a85d4' },
  { source: drizzleIcon, label: 'Drizzle', color: '#199f43' },
  { source: eslintIcon, label: 'ESLint', color: '#693acf' },
  { source: gitIcon, label: 'Git', color: '#d5512f' },
  { source: graphqlIcon, label: 'GraphQL', color: '#d32a61' },
  { source: mcpIcon, label: 'MCP', color: '#17a5af' },
  { source: npmIcon, label: 'npm', color: '#d52c36' },
  { source: standalone('npm-duo.svg'), label: 'npm Duo', color: '#d52c36' },
  { source: nuxtIcon, label: 'Nuxt', color: '#199f43' },
  { source: oxcIcon, label: 'Oxc', color: '#1ca1c7' },
  { source: standalone('oxc-fill.svg'), label: 'Oxc Filled', color: '#1ca1c7' },
  { source: postcssIcon, label: 'PostCSS', color: '#d52c36' },
  { source: prettierIcon, label: 'Prettier', color: '#17a5af' },
  { source: stylelintIcon, label: 'Stylelint', color: '#1ca1c7' },
  { source: svgoIcon, label: 'SVGO', color: '#199f43' },
  { source: terraformIcon, label: 'Terraform', color: '#693acf' },
  { source: vercelIcon, label: 'Vercel', color: 'currentColor' },
  { source: viteIcon, label: 'Vite', color: '#a631be' },
  { source: vscodeIcon, label: 'VS Code', color: '#1a85d4' },
  { source: standalone('wasm.svg'), label: 'WebAssembly', color: '#693acf' },
  {
    source: wasmDuoIcon,
    label: 'WebAssembly Duo',
    color: '#693acf',
  },
  { source: webpackIcon, label: 'Webpack', color: '#1a85d4' },
  { source: standalone('file.svg'), label: 'File', color: '#6c6c71' },
  { source: fileDuoIcon, label: 'File Duo', color: '#6c6c71' },
  {
    source: standalone('file-plus-duo.svg'),
    label: 'File Add Duo',
    color: '#199f43',
  },
  {
    source: standalone('file-symlink.svg'),
    label: 'File Symlink',
    color: '#1ca1c7',
  },
  {
    source: fileSymlinkDuoIcon,
    label: 'File Symlink Duo',
    color: '#1ca1c7',
  },
  { source: standalone('file-table.svg'), label: 'Table', color: '#199f43' },
  { source: fileTableDuoIcon, label: 'Table Duo', color: '#199f43' },
  { source: standalone('file-text.svg'), label: 'Text', color: '#6c6c71' },
  { source: fileTextDuoIcon, label: 'Text Duo', color: '#6c6c71' },
  { source: standalone('file-zip.svg'), label: 'Archive', color: '#d5a910' },
  { source: fileZipDuoIcon, label: 'Archive Duo', color: '#d5a910' },
  { source: standalone('folder.svg'), label: 'Folder', color: '#d5a910' },
  { source: folderDuoIcon, label: 'Folder Duo', color: '#d5a910' },
  {
    source: standalone('folder-open.svg'),
    label: 'Folder Open',
    color: '#d5a910',
  },
  {
    source: folderOpenDuoIcon,
    label: 'Folder Open Duo',
    color: '#d5a910',
  },
  {
    source: standalone('folder-plus-duo.svg'),
    label: 'Folder Add Duo',
    color: '#199f43',
  },
  {
    source: standalone('folder-zip.svg'),
    label: 'Folder Archive',
    color: '#d5a910',
  },
  {
    source: standalone('folder-zip-duo.svg'),
    label: 'Folder Archive Duo',
    color: '#d5a910',
  },
  { source: standalone('folders.svg'), label: 'Folders', color: '#d5a910' },
  { source: standalone('image.svg'), label: 'Image', color: '#d32a61' },
  { source: imageDuoIcon, label: 'Image Duo', color: '#d32a61' },
  { source: fontIcon, label: 'Font', color: '#a631be' },
  { source: bracesIcon, label: 'Braces', color: '#693acf' },
  { source: standalone('code.svg'), label: 'Code', color: '#1a85d4' },
  {
    source: standalone('code-block-duo.svg'),
    label: 'Code Block Duo',
    color: '#1a85d4',
  },
  { source: standalone('svg.svg'), label: 'SVG', color: '#d47628' },
  { source: svgDuoIcon, label: 'SVG Duo', color: '#d47628' },
  { source: standalone('server.svg'), label: 'Server', color: '#1ca1c7' },
  { source: serverDuoIcon, label: 'Server Duo', color: '#1ca1c7' },
  { source: standalone('extension.svg'), label: 'Extension', color: '#693acf' },
  { source: standalone('gear.svg'), label: 'Settings', color: '#6c6c71' },
  {
    source: standalone('IconLayers3Middle.svg'),
    label: 'Layers',
    color: '#1ca1c7',
  },
  { source: standalone('rss.svg'), label: 'RSS', color: '#d47628' },
] as const;

const sortedIcons = [...icons].sort((a, b) => a.label.localeCompare(b.label));

const title = 'Pierre Icons for VS Code and Cursor';
const description =
  'A colorful file icon theme for Visual Studio Code and Cursor, with languages, frameworks, tools, and common file types.';

export const metadata: Metadata = pageMetadata({
  title,
  description,
  path: '/icons',
});

function IconGlyph({
  className = 'size-6',
  color,
  source,
}: {
  className?: string;
  color: string;
  source: string;
}) {
  const maskImage = `url("${source}")`;

  return (
    <span
      aria-hidden="true"
      className={`${className} shrink-0`}
      style={{
        backgroundColor: color,
        maskImage,
        maskPosition: 'center',
        maskRepeat: 'no-repeat',
        maskSize: 'contain',
        WebkitMaskImage: maskImage,
        WebkitMaskPosition: 'center',
        WebkitMaskRepeat: 'no-repeat',
        WebkitMaskSize: 'contain',
      }}
    />
  );
}

export default function IconsPage() {
  return (
    <div className="mx-auto min-h-screen max-w-5xl px-5 xl:max-w-[80rem]">
      <Header className="-mb-[1px]" />
      <main>
        <section className="flex max-w-3xl flex-col gap-3 py-20 lg:max-w-4xl">
          <div aria-hidden="true" className="mb-2 flex gap-1.5">
            <IconGlyph className="size-8" color="#1a85d4" source={vscodeIcon} />
            <IconGlyph
              className="size-8"
              color="#693acf"
              source={wasmDuoIcon}
            />
            <IconGlyph
              className="size-8"
              color="#d52c36"
              source={standalone('npm-duo.svg')}
            />
          </div>
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl lg:text-6xl">
            Pierre icons
          </h1>
          <p className="text-md text-muted-foreground mb-2 max-w-[760px] text-pretty md:text-lg lg:text-xl">
            A colorful file icon theme for Visual Studio Code and Cursor.
            Includes languages, frameworks, developer tools, and common file
            types used across Pierre products. The{' '}
            <Link
              href="https://github.com/pierrecomputer/vscode-icons/tree/main/svgs"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground decoration-foreground/40 hover:decoration-foreground underline decoration-[1px] underline-offset-4 transition-colors"
            >
              source SVG files
            </Link>{' '}
            are available on GitHub.
          </p>

          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button asChild>
              <Link
                href="https://marketplace.visualstudio.com/items?itemName=pierrecomputer.pierre-vscode-icons"
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconBrandVsCode />
                Visual Studio Code
                <IconArrowUpRight />
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link
                href="https://open-vsx.org/extension/pierrecomputer/pierre-vscode-icons"
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconBrandCursor />
                Cursor
                <IconArrowUpRight />
              </Link>
            </Button>
          </div>
        </section>

        <section className="pb-16 md:pb-24" aria-label="Icons">
          <ul className="columns-1 gap-x-8 sm:columns-2 md:columns-3 lg:columns-4 xl:columns-5">
            {sortedIcons.map((icon) => (
              <li
                key={icon.label}
                className="mb-3 flex min-w-0 break-inside-avoid items-center gap-3"
              >
                <IconGlyph color={icon.color} source={icon.source} />
                <span className="truncate text-sm">{icon.label}</span>
              </li>
            ))}
          </ul>
        </section>

        <PierreCompanySection />
      </main>
      <Footer />
    </div>
  );
}
