# train-das simulator (web)

React + TypeScript + Vite + MapLibre. The full description is in the repository root `README.md`.

```bash
npm install      # once
npm run dev      # http://localhost:5174
npm run build    # static site in dist/, can be hosted on any web server
```

Needs Node.js 18 or newer. The app reads only the files in `public/data/`; the base map (OpenFreeMap) needs an internet connection.

## Phone app build

```bash
npm run build:app
```

builds the same app in "app" mode into one self-contained `index.html`
(`../app/android/app/src/main/assets/web/`), which the Android app shows in a
WebView. App mode adds the Live and Reports tabs and the phone settings (server IP,
phone position, battery saving); the files are in `src/app/`. The phone app's gradle
build runs this step itself.
