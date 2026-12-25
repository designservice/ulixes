import { defineConfig } from 'vitest/config';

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
