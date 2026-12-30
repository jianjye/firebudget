import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

/**
 * Vitest config is separate from vite.config.ts so the Tauri dev server stays
 * untouched. Tests run under jsdom with a setup file that stubs Tauri invoke.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    // `npm run coverage` → coverage/index.html. Measures only what unit tests load
    // from src/; the e2e suite isn't included.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/__tests__/**', 'src/**/*.test.{ts,tsx}', 'src/test/**', 'src/**/*.d.ts', 'src/routeTree.gen.ts', 'src/native/mock.ts', 'src/native/fixtures.ts'],
      reporter: ['text-summary', 'html'],
      reportsDirectory: 'coverage',
    },
  },
})
