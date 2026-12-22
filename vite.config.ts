import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

/** Which build this is, stamped in at build time so the running app can say so.
 *  Vercel sets these during the build; locally they are absent and it reads as
 *  a dev build. Injected explicitly rather than through Vite's envPrefix, which
 *  would expose every VERCEL_* variable to the browser — some of them secret. */
const BUILD_INFO = {
  commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 7),
  deployment: (process.env.VERCEL_DEPLOYMENT_ID ?? '').replace(/^dpl_/, '').slice(0, 8),
  env: process.env.VERCEL_ENV ?? 'local',
  builtAt: new Date().toISOString(),
}

export default defineConfig({
  define: { __BUILD__: JSON.stringify(BUILD_INFO) },
  // Respect PORT when the harness assigns one; fall back to Vite's default.
  server: process.env.PORT ? { port: Number(process.env.PORT), strictPort: true } : undefined,
  // The scanner's worker is a module that loads its engine as a module too.
  worker: { format: 'es' },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      // .mjs is the scanner's engine loader. Its large files (public/scan) stay
      // out: they download the first time Scan is used, see src/scan/files.ts.
      workbox: { globPatterns: ['**/*.{js,mjs,css,html}'] },
      manifest: {
        name: 'Flashy',
        short_name: 'Flashy',
        description: 'Minimal flashcards with spaced repetition',
        theme_color: '#fafaf8',
        background_color: '#fafaf8',
        display: 'standalone',
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
        // Shown when the app's icon is held down. Android shows three at most;
        // the links are resolved in src/shortcuts.ts.
        shortcuts: [
          { name: 'Scan Chinese', url: '/#/scan/zh', icon: 'scan' },
          { name: 'Read Chinese', url: '/#/read/zh', icon: 'read-zh' },
          { name: 'Read Indonesian', url: '/#/read/id', icon: 'read-id' },
        ].map(({ icon, ...shortcut }) => ({
          ...shortcut,
          short_name: shortcut.name,
          icons: [
            {
              src: `/shortcuts/${icon}.png`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        })),
      },
    }),
  ],
})
