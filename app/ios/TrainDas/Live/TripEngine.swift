import CoreLocation
import CoreMotion
import Foundation
import UIKit

/*
 * The trip recorder on iOS: the same job and the same protocol as the Android service
 * (android/app/src/main/java/uz/traindas/app/live). GNSS 1 Hz, accelerometer 50 Hz and
 * barometer go into one "sensors" packet every 100 ms; every packet is written to disk
 * first and sent over a WebSocket to the server, which acks the highest sequence number
 * it stored. Background location keeps the app running with the screen off. If iOS or
 * the user ends the app, the next launch resumes the saved trip from its files.
 *
 * Everything runs on one serial queue (`TripEngine.q`), except CLLocationManager,
 * which lives on the main thread and hands its fixes over.
 */

// MARK: - JSON helpers

func toJSON(_ o: Any) -> String {
  guard JSONSerialization.isValidJSONObject(o),
        let d = try? JSONSerialization.data(withJSONObject: o, options: [.withoutEscapingSlashes]) else { return "{}" }
  return String(decoding: d, as: UTF8.self)
}

func fromJSON(_ s: String) -> [String: Any]? {
  guard let d = s.data(using: .utf8) else { return nil }
  return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
}

/** Milliseconds on a clock that keeps counting while the phone sleeps (Android's elapsedRealtime). */
func monoMs() -> Int64 { Int64(clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000) }

func utcMs() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }

// MARK: - Trip config

/** What a trip needs to run; kept in UserDefaults so the next launch can resume it. */
struct TripConfig {
  var tripId: String
  var serverUrl: String // ws://192.168.43.10:8000/ws/phone
  var mode = "real" // real | record
  var direction: String? = nil // up | down | nil = detect
  var run: String? = nil // timetable run id, nil = detect
  var phoneFromFrontM = 0.0
  var finishing = false // the driver pressed finish; only the backlog is left to send
  var lang = "en"

  init?(json o: [String: Any]) {
    guard let id = o["tripId"] as? String, !id.isEmpty, let url = o["serverUrl"] as? String, !url.isEmpty else { return nil }
    tripId = id
    serverUrl = url
    mode = (o["mode"] as? String) ?? "real"
    let d = o["direction"] as? String
    direction = d == "up" || d == "down" ? d : nil
    run = (o["run"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    phoneFromFrontM = (o["phoneFromFrontM"] as? NSNumber)?.doubleValue ?? 0
    finishing = (o["finishing"] as? Bool) ?? false
    lang = (o["lang"] as? String) == "uz" ? "uz" : "en"
  }

  var json: [String: Any] {
    ["tripId": tripId, "serverUrl": serverUrl, "mode": mode, "direction": direction ?? NSNull(),
     "run": run ?? NSNull(), "phoneFromFrontM": phoneFromFrontM, "finishing": finishing, "lang": lang]
  }

  /** The start_trip message sent after every hello (the server treats it as idempotent). */
  var startMessage: [String: Any] {
    var m: [String: Any] = ["type": "start_trip", "v": 1, "trip": tripId, "mode": mode, "phone_from_front_m": phoneFromFrontM]
    if let direction { m["direction"] = direction }
    if let run { m["run"] = run }
    return m
  }

  private static let key = "trip.active"

  static func loadActive() -> TripConfig? {
    UserDefaults.standard.string(forKey: key).flatMap(fromJSON).flatMap(TripConfig.init(json:))
  }

  static func saveActive(_ c: TripConfig?) {
    if let c { UserDefaults.standard.set(toJSON(c.json), forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
  }
}

// MARK: - Packet store

/**
 * packets.jsonl, one packet per line in sequence order, written before sending. Nothing
 * is deleted: the file is the phone's own copy of the trip. What the server has not
 * acked is resent from memory or, after a restart, from the file.
 */
final class PacketStore {
  let dir: URL
  private let file: URL
  private let ackFile: URL
  private var handle: FileHandle?
  private var buffer = Data()
  private var linesInBuffer = 0
  private var unacked: [(seq: Int64, line: String)] = []
  private var head = 0 // unacked[..<head] are gone
  private(set) var lastSeq: Int64 = 0
  private(set) var acked: Int64 = 0
  static let maxInMemory = 36_000 // one hour at 10 packets per second

  init(dir: URL) {
    self.dir = dir
    file = dir.appendingPathComponent("packets.jsonl")
    ackFile = dir.appendingPathComponent("acked.txt")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    acked = (try? String(contentsOf: ackFile, encoding: .utf8)).flatMap { Int64($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? 0
    if let text = try? String(contentsOf: file, encoding: .utf8) {
      // resume: the last sequence number, and what the server has not confirmed yet
      for line in text.split(separator: "\n") {
        let l = String(line)
        guard let seq = PacketStore.seq(of: l) else { continue }
        lastSeq = max(lastSeq, seq)
        if seq > acked { keep(seq, l) }
      }
    } else {
      FileManager.default.createFile(atPath: file.path, contents: nil)
    }
    handle = try? FileHandle(forWritingTo: file)
    _ = try? handle?.seekToEnd()
  }

  static func seq(of line: String) -> Int64? {
    guard let o = fromJSON(line), let n = o["seq"] as? NSNumber, n.int64Value > 0 else { return nil }
    return n.int64Value
  }

  private var count: Int { unacked.count - head }

  private func keep(_ seq: Int64, _ line: String) {
    unacked.append((seq, line))
    if count > PacketStore.maxInMemory { head += 1 } // still on disk
    compact()
  }

  private func compact() {
    if head > 4096 && head * 2 > unacked.count {
      unacked.removeFirst(head)
      head = 0
    }
  }

  func nextSeq() -> Int64 { lastSeq += 1; return lastSeq }

  func append(_ seq: Int64, _ line: String) {
    buffer.append(Data(line.utf8))
    buffer.append(0x0A)
    keep(seq, line)
    linesInBuffer += 1
    if linesInBuffer >= 10 { flush() } // at most 1 s of data in memory only
  }

  func flush() {
    if !buffer.isEmpty { try? handle?.write(contentsOf: buffer) }
    buffer.removeAll(keepingCapacity: true)
    linesInBuffer = 0
  }

  func ack(_ seq: Int64) {
    guard seq > acked else { return }
    acked = min(seq, lastSeq)
    while head < unacked.count && unacked[head].seq <= acked { head += 1 }
    compact()
    try? String(acked).write(to: ackFile, atomically: true, encoding: .utf8)
  }

  /** Packets after `after`, oldest first; reads the file for what memory no longer holds. */
  func after(_ after: Int64, limit: Int) -> [(seq: Int64, line: String)] {
    var out: [(seq: Int64, line: String)] = []
    let firstInMemory = head < unacked.count ? unacked[head].seq : lastSeq + 1
    if after + 1 < firstInMemory {
      flush()
      if let text = try? String(contentsOf: file, encoding: .utf8) {
        for line in text.split(separator: "\n") {
          let l = String(line)
          guard let seq = PacketStore.seq(of: l), seq > after, seq < firstInMemory else { continue }
          out.append((seq, l))
          if out.count >= limit { return out }
        }
      }
    }
    var i = head
    while i < unacked.count && out.count < limit {
      if unacked[i].seq > after { out.append(unacked[i]) }
      i += 1
    }
    return out
  }

  var pending: Int64 { lastSeq - acked }

  var sizeBytes: Int64 {
    (((try? FileManager.default.attributesOfItem(atPath: file.path)[.size]) as? NSNumber)?.int64Value ?? 0) + Int64(buffer.count)
  }

  func close() {
    flush()
    try? handle?.close()
    handle = nil
  }
}

// MARK: - Sensors

/** GNSS, accelerometer and barometer, packed every 100 ms into one "sensors" packet (schema v1). */
final class SensorHub: NSObject, CLLocationManagerDelegate {
  private let q: DispatchQueue
  private let onPacket: ([String: Any]) -> Void
  private var lm: CLLocationManager?
  private let motion = CMMotionManager()
  private let altimeter = CMAltimeter()
  private let opQueue = OperationQueue()
  private var imu: [[String: Any]] = []
  private var imuStart: TimeInterval = 0
  private var baroHpa: Double?
  private var newFix: CLLocation?
  private var timer: DispatchSourceTimer?
  private var batteryAt: Int64 = 0
  private var batteryJSON: [String: Any] = [:]
  private(set) var fixes: Int64 = 0
  private(set) var lastFixMono: Int64 = 0
  private(set) var lastAccuracyM: Double?
  private(set) var lastSpeedMps: Double? // GNSS Doppler speed of the last fix (shown while offline)

  init(queue: DispatchQueue, onPacket: @escaping ([String: Any]) -> Void) {
    q = queue
    self.onPacket = onPacket
    opQueue.underlyingQueue = queue
    opQueue.maxConcurrentOperationCount = 1
  }

  func start() {
    DispatchQueue.main.async {
      let m = CLLocationManager()
      m.delegate = self
      m.desiredAccuracy = kCLLocationAccuracyBestForNavigation
      m.distanceFilter = kCLDistanceFilterNone
      m.activityType = .otherNavigation
      m.pausesLocationUpdatesAutomatically = false
      m.allowsBackgroundLocationUpdates = true
      m.showsBackgroundLocationIndicator = true
      m.startUpdatingLocation()
      self.lm = m
      UIDevice.current.isBatteryMonitoringEnabled = true
    }
    if motion.isAccelerometerAvailable {
      motion.accelerometerUpdateInterval = 0.02 // 50 Hz
      motion.startAccelerometerUpdates(to: opQueue) { [weak self] d, _ in
        guard let self, let d else { return }
        if self.imu.isEmpty { self.imuStart = d.timestamp }
        if self.imu.count >= 50 { return } // a stalled tick: keep the packet small
        // Android's sign and unit (m/s², +g up when lying flat), which the server expects
        let g = -9.80665
        self.imu.append(["dt_ms": Int((d.timestamp - self.imuStart) * 1000),
                         "ax": r4(d.acceleration.x * g), "ay": r4(d.acceleration.y * g), "az": r4(d.acceleration.z * g)])
      }
    }
    if CMAltimeter.isRelativeAltitudeAvailable() {
      altimeter.startRelativeAltitudeUpdates(to: opQueue) { [weak self] d, _ in
        if let d { self?.baroHpa = d.pressure.doubleValue * 10 } // kPa -> hPa
      }
    }
    let t = DispatchSource.makeTimerSource(queue: q)
    t.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100), leeway: .milliseconds(10))
    t.setEventHandler { [weak self] in self?.emit() }
    t.resume()
    timer = t
  }

  func stop() {
    timer?.cancel()
    timer = nil
    motion.stopAccelerometerUpdates()
    altimeter.stopRelativeAltitudeUpdates()
    let m = lm
    lm = nil
    DispatchQueue.main.async {
      m?.stopUpdatingLocation()
      m?.allowsBackgroundLocationUpdates = false
      m?.delegate = nil
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let l = locations.last else { return }
    q.async {
      self.newFix = l
      self.fixes += 1
      self.lastFixMono = monoMs()
      self.lastAccuracyM = l.horizontalAccuracy >= 0 ? l.horizontalAccuracy : nil
      self.lastSpeedMps = l.speed >= 0 ? l.speed : nil
    }
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}

  private func emit() {
    var p: [String: Any] = ["type": "sensors", "v": 1, "t_mono_ms": monoMs(), "t_utc_ms": utcMs()]
    if let f = newFix {
      p["gnss"] = fixJSON(f)
      newFix = nil
    }
    if let b = baroHpa { p["baro_hpa"] = (b * 1000).rounded() / 1000 }
    p["imu"] = imu
    imu.removeAll(keepingCapacity: true)
    p["device"] = battery()
    onPacket(p)
  }

  private func fixJSON(_ l: CLLocation) -> [String: Any] {
    var o: [String: Any] = ["t_fix_ms": Int64((l.timestamp.timeIntervalSince1970 * 1000).rounded()),
                            "lat": l.coordinate.latitude, "lon": l.coordinate.longitude]
    if l.verticalAccuracy >= 0 { o["alt_m"] = l.altitude; o["acc_v_m"] = l.verticalAccuracy }
    if l.horizontalAccuracy >= 0 { o["acc_h_m"] = l.horizontalAccuracy }
    if l.speed >= 0 { o["spd_mps"] = l.speed }
    if l.speedAccuracy >= 0 { o["spd_acc_mps"] = l.speedAccuracy }
    if l.course >= 0 { o["bearing"] = l.course }
    return o // iOS does not say how many satellites were used
  }

  private func battery() -> [String: Any] {
    let now = monoMs()
    if now - batteryAt > 30_000 {
      batteryAt = now
      DispatchQueue.main.async {
        let d = UIDevice.current
        var o: [String: Any] = ["charging": d.batteryState == .charging || d.batteryState == .full]
        if d.batteryLevel >= 0 { o["battery"] = (Double(d.batteryLevel) * 100).rounded() / 100 }
        self.q.async { self.batteryJSON = o }
      }
    }
    return batteryJSON
  }
}

private func r4(_ x: Double) -> Double { (x * 10000).rounded() / 10000 }

// MARK: - Link

/**
 * The WebSocket to the server. On every (re)connect: hello -> the server's ack ->
 * start_trip -> resend everything after the ack -> live packets. Reconnects with
 * backoff 1, 2, 5, 10 s; a ping every 5 s; a link silent for 15 s is dropped.
 */
final class Link: NSObject, URLSessionWebSocketDelegate {
  private let cfg: TripConfig
  private let store: PacketStore
  private let q: DispatchQueue
  private let onState: (String, String?) -> Void
  private let onMessage: ([String: Any]) -> Void
  private var session: URLSession!
  private var task: URLSessionWebSocketTask?
  private var ready = false // hello answered, backlog being sent or sent
  private var sentUpTo: Int64 = 0 // highest seq handed to this socket
  private var inFlight = 0 // sends not yet completed
  private var lastHeard: Int64 = 0
  private var attempt = 0
  private var stopped = false
  private var pendingControl: [[String: Any]] = [] // mark_station
  private var finishing = false // send "finish" once every stored packet is on the wire
  private var keepAlive: DispatchSourceTimer?
  private(set) var state = "idle"
  private let backoff: [Double] = [1, 2, 5, 10]

  init(cfg: TripConfig, store: PacketStore, queue: DispatchQueue,
       onState: @escaping (String, String?) -> Void, onMessage: @escaping ([String: Any]) -> Void) {
    self.cfg = cfg
    self.store = store
    q = queue
    self.onState = onState
    self.onMessage = onMessage
    super.init()
    let ops = OperationQueue()
    ops.underlyingQueue = queue
    ops.maxConcurrentOperationCount = 1
    let conf = URLSessionConfiguration.default
    conf.timeoutIntervalForRequest = 10
    conf.waitsForConnectivity = false
    session = URLSession(configuration: conf, delegate: self, delegateQueue: ops)
  }

  func start() {
    stopped = false
    connect()
    let t = DispatchSource.makeTimerSource(queue: q)
    t.schedule(deadline: .now() + 5, repeating: 5)
    t.setEventHandler { [weak self] in self?.tick() }
    t.resume()
    keepAlive = t
  }

  func stop() {
    stopped = true
    keepAlive?.cancel()
    keepAlive = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
    session.invalidateAndCancel()
    setState("idle", nil)
  }

  /** A new packet is on disk: send it now if the link is up. */
  func packetStored() { if ready { pump() } }

  /** Control messages are kept until a connected socket takes them. */
  func sendControl(_ msg: [String: Any]) {
    pendingControl.append(msg)
    if ready { flushControl() }
  }

  /** Finish after the backlog: the server must have every packet before it closes the trip. */
  func finishAfterBacklog() {
    finishing = true
    if ready { pump() }
  }

  private func setState(_ s: String, _ detail: String?) {
    state = s
    onState(s, detail)
  }

  private func connect() {
    guard !stopped else { return }
    guard let url = URL(string: cfg.serverUrl) else { return setState("server_error", "bad address \(cfg.serverUrl)") }
    ready = false
    inFlight = 0
    lastHeard = monoMs() // the silence clock starts at the dial
    setState("connecting", cfg.serverUrl)
    let t = session.webSocketTask(with: url)
    t.maximumMessageSize = 4 * 1024 * 1024
    task = t
    t.resume()
    receive(t)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    guard webSocketTask === task else { return }
    lastHeard = monoMs()
    send(["type": "hello", "v": 1, "trip": cfg.tripId, "last_seq": store.lastSeq])
    setState("handshake", nil)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                  didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
    guard webSocketTask === task else { return }
    retry("closed by server: \(closeCode.rawValue)")
  }

  func urlSession(_ session: URLSession, task t: URLSessionTask, didCompleteWithError error: Error?) {
    guard t === task else { return }
    retry(error?.localizedDescription ?? "closed")
  }

  private func receive(_ t: URLSessionWebSocketTask) {
    t.receive { [weak self] result in
      guard let self else { return }
      self.q.async {
        guard t === self.task else { return }
        switch result {
        case .failure(let e):
          self.retry(e.localizedDescription)
        case .success(let m):
          var text: String?
          switch m {
          case .string(let s): text = s
          case .data(let d): text = String(data: d, encoding: .utf8)
          @unknown default: text = nil
          }
          if let text { self.handle(text) }
          self.receive(t)
        }
      }
    }
  }

  private func handle(_ text: String) {
    lastHeard = monoMs()
    guard let msg = fromJSON(text) else { return }
    switch msg["type"] as? String {
    case "ack":
      store.ack((msg["seq"] as? NSNumber)?.int64Value ?? 0)
      if !ready {
        // first ack on this socket: start the trip again and resend after it
        ready = true
        attempt = 0
        sentUpTo = store.acked
        send(cfg.startMessage)
        setState("connected", nil)
        flushControl()
        pump()
      }
    case "error":
      onState("server_error", msg["error"] as? String)
    default:
      break
    }
    onMessage(msg)
  }

  private func send(_ obj: [String: Any]) { sendText(toJSON(obj)) }

  private func sendText(_ text: String) {
    guard let t = task else { return }
    inFlight += 1
    t.send(.string(text)) { [weak self] err in
      guard let self else { return }
      self.q.async {
        guard t === self.task else { return }
        self.inFlight -= 1
        if let err { return self.retry(err.localizedDescription) }
        if self.ready && self.inFlight < 100 { self.pump() }
      }
    }
  }

  private func retry(_ why: String) {
    guard task != nil else { return } // already retrying
    ready = false
    let old = task
    task = nil // late callbacks of the old socket are ignored from here
    old?.cancel(with: .goingAway, reason: nil)
    inFlight = 0
    if stopped { return }
    let delay = backoff[min(attempt, backoff.count - 1)]
    attempt += 1
    setState("offline", "\(why); retry in \(Int(delay)) s")
    q.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self, !self.stopped, self.task == nil else { return }
      self.connect()
    }
  }

  /** Send stored packets after what this socket already got, a few hundred at a time. */
  private func pump() {
    while ready && task != nil && inFlight < 400 {
      let batch = store.after(sentUpTo, limit: 200)
      if batch.isEmpty {
        if finishing && sentUpTo >= store.lastSeq { send(["type": "finish"]) }
        return
      }
      for p in batch {
        sendText(p.line)
        sentUpTo = p.seq
      }
    }
  }

  private func flushControl() {
    while !pendingControl.isEmpty && task != nil {
      send(pendingControl.removeFirst())
    }
  }

  private func tick() {
    guard !stopped else { return }
    if task != nil {
      let silent = monoMs() - lastHeard
      if silent > 15_000 && (state != "connecting" || silent > 30_000) {
        retry("no answer for \(silent / 1000) s") // dead link: drop it and dial again
      } else if ready {
        send(["type": "ping", "t": utcMs()])
      }
    }
  }
}

// MARK: - Engine

/** The trip itself; outlives the React Native module (which may reload). */
final class TripEngine {
  static let shared = TripEngine()
  let q = DispatchQueue(label: "uz.traindas.trip")

  /** (event name, JSON text) to the module: TripStatus, TripState. */
  var sink: ((String, String) -> Void)?
  private(set) var lastStatus: [String: Any] = ["active": false]
  private(set) var lastState: [String: Any]?

  private var cfg: TripConfig?
  private var store: PacketStore?
  private var hub: SensorHub?
  private var link: Link?
  private var startedMono: Int64 = 0
  private var finished = false
  private var finishing = false
  private var statusTimer: DispatchSourceTimer?

  static func tripDir(_ id: String) -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("trips").appendingPathComponent(id)
  }

  var active: TripConfig? { q.sync { cfg } }

  func start(_ config: TripConfig) {
    q.async {
      if self.cfg?.tripId == config.tripId { return }
      self.begin(config)
    }
  }

  /** The saved trip that was not finished or stopped (the app was ended): go on with it. */
  func resume() -> Bool {
    guard let c = TripConfig.loadActive() else { return false }
    start(c)
    return true
  }

  func finish() { q.async { self.finishTrip() } }

  func stop() { q.async { self.stopTrip(finished: false) } }

  func markStation(_ id: String) {
    q.async { self.link?.sendControl(["type": "mark_station", "station": id]) }
  }

  /** status, state and the saved config, as one JSON text (the Android module's shape). */
  func statusText() -> String {
    q.sync {
      var out: [String: Any] = ["status": lastStatus, "state": lastState ?? NSNull()]
      if let c = TripConfig.loadActive() { out["config"] = c.json }
      return toJSON(out)
    }
  }

  // ── on q ──
  private func begin(_ config: TripConfig) {
    end()
    cfg = config
    finished = false
    finishing = config.finishing
    TripConfig.saveActive(config)
    startedMono = monoMs()
    let s = PacketStore(dir: TripEngine.tripDir(config.tripId))
    store = s
    try? toJSON(config.json).write(to: s.dir.appendingPathComponent("config.json"), atomically: true, encoding: .utf8)
    let l = Link(cfg: config, store: s, queue: q,
                 onState: { [weak self] _, detail in self?.publishStatus(detail: detail) },
                 onMessage: { [weak self] m in self?.serverMessage(m) })
    link = l
    if !config.finishing {
      let h = SensorHub(queue: q) { [weak self, weak s, weak l] packet in
        guard let self, let s, let l, self.cfg != nil else { return }
        var p = packet
        p["trip"] = config.tripId
        let seq = s.nextSeq()
        p["seq"] = seq
        s.append(seq, toJSON(p))
        l.packetStored()
      }
      hub = h
      h.start()
    }
    l.start()
    if config.finishing { l.finishAfterBacklog() }
    publishStatus(detail: nil)
    let t = DispatchSource.makeTimerSource(queue: q)
    t.schedule(deadline: .now() + 1, repeating: 1)
    t.setEventHandler { [weak self] in self?.publishStatus(detail: nil) }
    t.resume()
    statusTimer = t
  }

  private func end() {
    statusTimer?.cancel()
    statusTimer = nil
    hub?.stop()
    hub = nil
    link?.stop()
    link = nil
    store?.close()
    store = nil
    cfg = nil
  }

  /** Stop the sensors now; keep going until the server has every packet and says "finished". */
  private func finishTrip() {
    guard var c = cfg else { return }
    finishing = true
    c.finishing = true
    cfg = c
    TripConfig.saveActive(c)
    hub?.stop()
    hub = nil
    store?.flush()
    link?.finishAfterBacklog()
  }

  private func stopTrip(finished done: Bool) {
    end()
    TripConfig.saveActive(nil)
    emitStatus(["active": false, "finished": done])
  }

  private func serverMessage(_ m: [String: Any]) {
    switch m["type"] as? String {
    case "state":
      lastState = m
      sink?("TripState", toJSON(m))
    case "finished":
      finished = true
      sink?("TripState", toJSON(m))
      stopTrip(finished: true) // the trip is closed on the server; files stay on the phone
    default:
      break
    }
  }

  private func publishStatus(detail: String?) {
    guard let c = cfg else { return }
    let s = store
    let h = hub
    let now = monoMs()
    var o: [String: Any] = [
      "active": true, "trip": c.tripId, "server": c.serverUrl, "link": link?.state ?? "idle",
      "seq": s?.lastSeq ?? 0, "acked": s?.acked ?? 0, "pending": s?.pending ?? 0, "bytes": s?.sizeBytes ?? 0,
      "fixes": h?.fixes ?? 0, "running_s": (now - startedMono) / 1000,
      "finished": finished, "finishing": finishing && !finished,
    ]
    o["fix_age_s"] = (h == nil || h!.lastFixMono == 0) ? NSNull() : Double(now - h!.lastFixMono) / 1000
    o["accuracy_m"] = h?.lastAccuracyM ?? NSNull()
    o["gps_speed_kmh"] = h?.lastSpeedMps.map { ($0 * 36).rounded() / 10 } ?? NSNull()
    if let detail { o["link_detail"] = detail }
    emitStatus(o)
  }

  private func emitStatus(_ o: [String: Any]) {
    lastStatus = o
    sink?("TripStatus", toJSON(o))
  }
}

// MARK: - Location permission

/** Asks for location (while in use is enough: background updates go on for a trip started in the app). */
final class LocationPermission: NSObject, CLLocationManagerDelegate {
  static let shared = LocationPermission()
  private var manager: CLLocationManager?
  private var waiting: [(Bool) -> Void] = []

  private static func ok(_ s: CLAuthorizationStatus) -> Bool { s == .authorizedWhenInUse || s == .authorizedAlways }

  /** Calls back on the main thread with whether the app may use location. */
  func ensure(_ done: @escaping (Bool) -> Void) {
    DispatchQueue.main.async {
      let m = self.manager ?? CLLocationManager()
      self.manager = m
      m.delegate = self
      let s = m.authorizationStatus
      if s != .notDetermined { return done(LocationPermission.ok(s)) }
      self.waiting.append(done)
      m.requestWhenInUseAuthorization()
    }
  }

  func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
    let s = m.authorizationStatus
    if s == .notDetermined { return }
    let w = waiting
    waiting = []
    w.forEach { $0(LocationPermission.ok(s)) }
  }
}
