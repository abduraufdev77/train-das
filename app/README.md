# Train DAS phone app

Android and iOS app (React Native) that records a real trip on the Toshkent-Janubiy ↔
Xo'jakent line and shows the driver the laptop's advice. The laptop runs the server in
`../server` (model, NeTrainSim, trip recorder); the phone and the laptop talk over
the phone's Wi-Fi hotspot.

## What runs where

- **Phone, native (Kotlin, `android/app/src/main/java/uz/traindas/app/live`).**
  A foreground service (type location) with a wake lock. It reads GNSS (1 Hz),
  accelerometer (50 Hz) and barometer, writes every packet to disk first
  (`files/trips/<trip>/packets.jsonl`) and sends it to `ws://<laptop>:8000/ws/phone`.
  A packet leaves the disk queue only after the laptop acks it. The service keeps
  running with the screen off and after the app is swiped away; if Android kills it,
  it comes back (START_STICKY) and goes on with the same trip.
- **iPhone, native (Swift, `ios/TrainDas/Live`).** The same recorder and the same
  protocol: background location (the blue pill in the status bar) keeps GNSS,
  accelerometer, barometer and the link running with the screen off; packets go to
  `Application Support/trips/<trip>/packets.jsonl` first. iOS has no foreground
  service: if the app is swiped away, recording stops, and the next launch goes on
  with the same trip. Downloads go to the Files app (On My iPhone › Train DAS).
- **Phone, UI (`App.tsx`).** A WebView that shows the web app (`../web`), built in
  "app" mode, so the screens and components are the same as on
  train-das.vercel.app. Four tabs:
  - **Live**: a new trip, then the driver display (advice, speed with its limit,
    next stop with departure and time left, energy, link and GPS). The trip's mode is
    **Real trip** (the phone records, the server advises) or **Simulation** (the
    server drives a virtual train and the app shows its display). The display is fed
    by the service; closing the UI does not touch the recording.
    With no fresh state from the server for 3 s (the hotspot dropped, the laptop
    asleep) the advice shows as paused ("No link to the server"), the speed comes from
    the phone's own GPS and the distance and times are dimmed; the recording goes on
    and is resent when the link is back.
  - **Simulator**: the web simulator, offline, on the phone. Each run that is played
    is kept as a report.
  - **Reports**: every live trip on the server and every simulator run. A live
    trip's report: totals, speed and energy along the trip, stops, and the files to
    download into the phone's `Download/TrainDAS` folder.
  - **Settings**: the web settings plus server IP, phone position and battery
    saving. The language is English or Uzbek (English by default); the trip
    notification uses the language the app had when the trip started.

  The page talks to the app through a small bridge (`web/src/app/native.ts`,
  `App.tsx`): HTTP to the server, trip start and finish, battery saving, downloads.
- **Laptop.** Works out position and speed, runs the model, writes the trip files
  (`server/README.md`, "Live trips").

## Build and install

Needs JDK 17+ (Android Studio's own works), the Android SDK and Node 20+.

```bash
npm install && (cd ../web && npm install)
```

```bash
cd android && JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleDebug
```

```bash
adb install -r -g android/app/build/outputs/apk/debug/app-debug.apk
```

The gradle build first runs `npm run build:app` in `../web` and puts the page into
the APK's assets (`-PskipWebBuild` skips that step). The debug APK carries its JS
bundle, so it runs without Metro. The map tiles (OpenFreeMap) need internet; the
rest works offline.

Checks: `npx tsc --noEmit`, `npx eslint App.tsx src`, `npx jest`; for the page, the
checks in `../web`.

For a phone to test on, build the release APK (signed with the debug key, so it
installs anywhere but is not for Google Play):

```bash
cd android && JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`; copy it to the
phone and open it.

### iOS

An iPhone app cannot be handed out as a file like the APK: each person builds it on
their own Mac, with their own Apple ID, and installs it on their own iPhone over a
cable. A free Apple ID is enough; the app then runs for 7 days, after which building
and installing again renews it (trips and settings stay on the phone).

Needs a Mac with Xcode 16 or newer, Node 20+ and CocoaPods (`brew install cocoapods`).

1. Get the code and the packages (from the repository root):

   ```bash
   npm --prefix web install && npm --prefix app install
   ```

   ```bash
   cd app/ios && pod install
   ```

2. Open the workspace (not the `.xcodeproj`):

   ```bash
   open app/ios/TrainDas.xcworkspace
   ```

3. In Xcode, sign in with your Apple ID (Xcode › Settings › Accounts). Select the
   TrainDas target › **Signing & Capabilities**: set **Team** to your own team, and
   change **Bundle Identifier** to something of your own (e.g.
   `uz.traindas.app.yourname`): `uz.traindas.app` already belongs to another team.
4. Product › Scheme › Edit Scheme › Run › Build Configuration: **Release** (Debug
   loads the app's code from a Metro server on the Mac).
5. Connect the iPhone with a cable, unlock it and tap **Trust**. Turn on
   Settings › Privacy & Security › **Developer Mode** (the phone restarts).
6. Pick the iPhone at the top of Xcode and press **Run** (▶).
7. The first time, on the iPhone: Settings › General › VPN & Device Management ›
   your Apple ID › **Trust**. Then open Train DAS, allow location **Always**, and set
   the server address in Settings (below).

The "Bundle web UI" build phase runs `npm run build:app` in `../web` and copies the
page into the app (`SKIP_WEB_BUILD=1` uses the last build). The simulator reaches the
server at `localhost:8000`.

## On the train

1. Laptop: start the server (`server/docker-compose.yaml`), join the phone's hotspot,
   note the laptop's address (`ipconfig getifaddr en0`).
2. Phone: allow location and notifications; turn battery saving off for the app
   (Settings shows a button when it is on).
3. Settings: server IP (the laptop's address, for example `192.168.43.20:8000`),
   "Check".
4. Live, ▶, mode **Real trip**:
   - **Record only** records; the driver display shows no advice.
     **With advice** shows it.
   - Direction and service can stay on auto: the direction comes from the movement,
     the service from the timetable at the start station.
   - The start can be anywhere: at a station or between stations.
5. "Start trip". The notification shows next stop, speed, link and the queue.
6. The trip ends by itself after 1 minute standing at the last station. Before that,
   ■ then "Finish" ends it: sensors stop at once, the rest of the queue goes to
   the laptop, then the laptop writes the result files and the service stops. With no
   link this waits; nothing is lost. Either way the app then opens the trip's report.
   "Stop" stops recording without closing the trip on the laptop.

If the phone restarts during a trip, opening the app starts the same trip again.

The files are in `server/data/live/<trip>/`: `dataset_50m.csv` (everything combined,
a row per 50 m; the report's "Download all data" button), `live_feed.csv` (the web Live page's
download format), `rows_1s.csv`, `bins_50m.csv`, `result_50m.csv` (same columns as
the RL `result_50m.csv`), `stops.json`, `summary.json` and the raw log. The report in
the Reports tab saves any of them to the phone.

## Without a train

- **Simulation** mode in Live: the server drives a virtual train from any station and
  the app shows its display.
- **Simulator** tab: the web simulator, with no server.
- **Emulator:** the app reaches the laptop at `10.0.2.2:8000`; GPS can be driven with
  `adb emu geo fix <lon> <lat> <alt> <sats> <knots>` once a second.
