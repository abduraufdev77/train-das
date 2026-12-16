# Train DAS phone app

Android app (React Native) that records a real trip on the Toshkent-Janubiy ↔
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
- **Phone, JS (`App.tsx`, `src/`).** Three tabs, in the web app's style:
  - **Safar**: a new trip, then the driver display (advice, speed with its limit,
    next stop with departure and time left, energy, link and GPS). The display is fed
    by the service; closing the UI does not touch the recording.
  - **Safarlar**: the trips on the laptop. A trip's report: totals, the route on a
    map of the line (drawn from `src/data/line.json`, no map tiles, works offline),
    speed and energy along the trip, stops, and the files to download into the
    phone's `Download/TrainDAS` folder.
  - **Sozlamalar**: laptop address, language, phone position, battery saving, and a
    virtual train for trying the app without a train.

  `src/data/line.json` is made from `web/public/data/route.json` by
  `python3 scripts/make-line.py`.
- **Laptop.** Works out position and speed, runs the model, writes the trip files
  (`server/README.md`, "Live trips").

## Build and install

Needs JDK 17+ (Android Studio's own works), the Android SDK and Node 20+.

```bash
npm install
```

```bash
cd android && JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ./gradlew assembleDebug
```

```bash
adb install -r -g android/app/build/outputs/apk/debug/app-debug.apk
```

The debug APK carries its JS bundle, so it runs without Metro. `npm start` with
`npx react-native run-android` is only for working on the UI.

Checks: `npx tsc --noEmit`, `npx eslint App.tsx src`, `npx jest`.

## On the train

1. Laptop: start the server (`server/docker-compose.yaml`), join the phone's hotspot,
   note the laptop's address (`ipconfig getifaddr en0`).
2. Phone: allow location and notifications; turn battery saving off for the app (the
   Safar tab shows a button when it is on).
3. Sozlamalar: laptop address (for example `192.168.43.20:8000`), "Tekshirish".
4. Safar:
   - **Faqat yozish** records only; the driver display shows no advice.
     **Tavsiya bilan** shows it.
   - Direction and service can stay on auto: the direction comes from the movement,
     the service from the timetable at the start station.
   - The start can be anywhere: at a station or between stations.
5. "Safarni boshlash". The notification shows next stop, speed, link and the queue.
6. The trip ends by itself after 1 minute standing at the last station. Before that,
   "Safarni yakunlash" ends it: sensors stop at once, the rest of the queue goes to
   the laptop, then the laptop writes the result files and the service stops. With no
   link this waits; nothing is lost. Either way the app then opens the trip's report.
   "Yozuvni bekor qilish" stops recording without closing the trip on the laptop.

If the phone restarts during a trip, opening the app starts the same trip again.

The files are in `server/data/live/<trip>/`: `live_feed.csv` (the web Live page's
download format), `rows_1s.csv`, `bins_50m.csv`, `result_50m.csv` (same columns as
the RL `result_50m.csv`), `stops.json`, `summary.json` and the raw log. The report in
the Safarlar tab saves any of them to the phone.

## Without a train

- **Virtual train** in Sozlamalar: the server drives a train itself and the app shows
  its display.
- **Emulator:** the app reaches the laptop at `10.0.2.2:8000`; GPS can be driven with
  `adb emu geo fix <lon> <lat> <alt> <sats> <knots>` once a second.
