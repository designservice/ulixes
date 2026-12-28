import { buildStyles, styleFiles } from './scripts/build-styles.mjs';
import esbuild from 'esbuild';
import process from 'process';
import {readFileSync} from 'node:fs';

const prod = process.argv[2] === 'production';

const context = await esbuild.context({
  platform: 'browser',
  // Obsidian may paint the first dialog before loading styles.css.
  // Bundle only the lock rules, using the same source as normal rendering.
  plugins: [{
    // Only SyntaxValidator is used. The package's barrel also starts the
    // business rules engine, which reads Node's Buffer at module load on iOS.
    name: 'theme-xml-syntax-only',
    setup(build) {
      build.onLoad({ filter: /[/\\]fast-xml-validator[/\\]src[/\\]fxv\.js$/ }, () => ({
        contents: "export { default as SyntaxValidator } from './SyntaxValidator.js'",
        loader: 'js',
      }));
    },
  }, {
    name: 'startup-styles',
    setup(build) {
      build.onLoad({ filter: /[/\\]startup\.css$/ }, ({path}) => {
        const sections = [...buildStyles().matchAll(
          /\/\* ulixes:early-start \*\/([\s\S]*?)\/\* ulixes:early-end \*\//g,
        )].map(match => match[1]);
        if (sections.length !== 2) throw Error('Missing startup lock styles');
        return {
          contents: [readFileSync(path, 'utf8'), ...sections].join('\n'),
          loader: 'text', watchFiles: styleFiles,
        };
      });
    },
  }],
  metafile: true,
  banner: {
    js: '/*!\n' + ['LICENSE', 'THIRD_PARTY_NOTICES.md'].map(file =>
      readFileSync(file, 'utf8').replaceAll('*/', '* /')).join('\n') + '\n*/',
  },
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: [
    'obsidian',
    '@codemirror/autocomplete',
    '@codemirror/collab',
    '@codemirror/commands',
    '@codemirror/language',
    '@codemirror/lint',
    '@codemirror/search',
    '@codemirror/state',
    '@codemirror/view',
    '@lezer/common',
    '@lezer/highlight',
    '@lezer/lr',

  ],
  alias: {
    // Both import and portable Markdown export run without Web Workers.
    '@zip.js/zip.js': '@zip.js/zip.js/lib/zip-no-worker.js',
  },
  format: 'cjs',
  target: 'es2021',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  minify: prod,
});

if (prod) {
  try {
    const {metafile} = await context.rebuild();
    for (const output of Object.values(metafile.outputs)) {
      for (const dep of output.imports) {
        if (!/^(obsidian|@codemirror\/[a-z-]+|@lezer\/[a-z-]+)$/.test(dep.path))
          throw new Error('Unexpected dependency: ' + dep.path);
      }
    }
  } finally { await context.dispose(); }
} else {
  await context.watch();
}
