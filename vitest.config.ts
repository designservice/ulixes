import { buildStyles } from './scripts/build-styles.mjs';
import { defineConfig } from 'vitest/config';

// Direct Vitest runs, including fresh checkouts, exercise the shipped CSS.
buildStyles();

export default defineConfig({
  resolve: {
    alias: {
      obsidian: new URL('./tests/mocks/obsidian.ts', import.meta.url).pathname,
    },
  },
  test: {
    css: {include: [/startup\.css/]},
    include: ['tests/**/*.test.ts'],
    exclude: ['work/**', 'node_modules/**'],
  },
});
