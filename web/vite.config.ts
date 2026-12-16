import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

// https://vite.dev/config/
// Always serve on 5174 (5173 is used by another local project). strictPort: fail instead of silently picking another port.
//
// `vite build --mode app` builds the same app for the Android phone app (../app): one self-contained
// index.html (scripts, styles, fonts, the line data and the simulation worker inlined) in the app's assets,
// opened from file:// in a WebView. The app mode adds the Live and Reports tabs (src/app).
export default defineConfig(({ mode }) => {
  const app = mode === 'app'
  return {
    plugins: [react(), ...(app ? [viteSingleFile()] : [])],
    server: { port: 5174, strictPort: true },
    preview: { port: 5174, strictPort: true },
    ...(app && {
      base: './',
      publicDir: false,
      // the simulation runs in an inlined worker (a separate worker file cannot load from file://)
      resolve: { alias: [{ find: /^\.{1,2}\/lib\/simClient$/, replacement: '/src/lib/simClient.app.ts' }] },
      build: { outDir: '../app/android/app/src/main/assets/web', emptyOutDir: true, chunkSizeWarningLimit: 8000 },
    }),
  }
})
