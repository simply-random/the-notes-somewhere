import react from '@vitejs/plugin-react'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Text recognition (Tesseract) runs in the browser from files this app serves at /ocr/, so it works
// offline and nothing is sent elsewhere. They are fetched the first time something is recognised.
const OCR_FILES: Record<string, string> = {
  'worker.min.js': 'node_modules/tesseract.js/dist/worker.min.js',
  'tesseract-core-simd-lstm.wasm.js': 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'eng.traineddata.gz': 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
}

function ocrAssets(): Plugin {
  return {
    name: 'ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /\/ocr\/([^?]+)/.exec(req.url ?? '')
        const file = m && OCR_FILES[m[1]]
        if (!file) return next()
        res.setHeader('Content-Type', file.endsWith('.gz') ? 'application/octet-stream' : 'text/javascript')
        createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const [name, file] of Object.entries(OCR_FILES)) this.emitFile({ type: 'asset', fileName: `ocr/${name}`, source: readFileSync(file) })
    },
  }
}

// PWA: installable on Windows (Edge/Chrome "Install app") and phones, and the app shell is cached so
// it opens offline. Notes themselves live in IndexedDB.
export default defineConfig(({ mode }) => ({
  // "npm run build:pages": GitHub Pages serves the app from a folder named after the repository.
  base: mode === 'pages' ? '/the-notes-finally/' : '/',
  plugins: [
    react(),
    ocrAssets(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'The Notes, Finally',
        short_name: 'Notes, Finally',
        description: 'Notebooks, sections and freeform pages, stored on this device.',
        theme_color: '#3a50a8',
        background_color: '#f5f5f5',
        display: 'standalone',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
        // Long-press (phone) or right-click (Windows) on the installed app's icon.
        shortcuts: [{ name: 'New quick note', short_name: 'Quick note', url: './?quick-note' }],
        // The installed app shows up in other apps' Share menu (Android); the shared text becomes a quick note.
        share_target: { action: './share-target', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } },
      },
      workbox: {
        // KaTeX's fonts too, so equations look right offline; the PDF reader and diagrams (.mjs, large) too.
        globPatterns: ['**/*.{js,mjs,css,html,svg,woff2}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        // Text recognition files are large: cached the first time they are used, not up front.
        globIgnores: ['ocr/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'ocr', expiration: { maxEntries: 10 } },
          },
        ],
        // Opens the app on its Due list when a due-date reminder is clicked.
        importScripts: ['notify-sw.js'],
      },
    }),
  ],
  // `npm run dev` / `npm run preview`: sync goes to a server running on this PC
  // (npm start), or the one in NOTES_SERVER (e.g. https://192.168.1.10:8443).
  server: { proxy: devProxy() },
  preview: { proxy: devProxy() },
}))

function devProxy() {
  const target = process.env.NOTES_SERVER || `${existsSync('server/certs/server.crt') ? 'https' : 'http'}://localhost:8443`
  // The server only takes requests that come from its own address.
  const headers = { origin: target }
  return {
    '/api': { target, headers, secure: false, changeOrigin: true },
    '/sync': { target: target.replace(/^http/, 'ws'), headers, ws: true, secure: false, changeOrigin: true },
  }
}
