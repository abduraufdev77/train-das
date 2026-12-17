import Foundation
import React

/**
 * JS side: NativeModules.TripRecorder (app/src/native/trip.ts), the same methods and
 * events (TripStatus, TripState) as the Android module. The trip itself runs in
 * TripEngine, which outlives this module.
 */
@objc(TripRecorder)
final class TripRecorder: RCTEventEmitter {
  private var listening = false

  override init() {
    super.init()
    TripEngine.shared.sink = { [weak self] name, json in
      guard let self, self.listening else { return }
      self.sendEvent(withName: name, body: json)
    }
  }

  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["TripStatus", "TripState"] }
  override func startObserving() { listening = true }
  override func stopObserving() { listening = false }

  /** Where the web app is inside the app bundle (copied there by the "Bundle web UI" build phase). */
  override func constantsToExport() -> [AnyHashable: Any] {
    let page = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web")
    return ["webIndex": page?.absoluteString ?? "", "webDir": page?.deletingLastPathComponent().absoluteString ?? ""]
  }

  @objc(start:resolver:rejecter:)
  func start(_ config: NSDictionary, resolver resolve: @escaping RCTPromiseResolveBlock,
             rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let cfg = TripConfig(json: config as? [String: Any] ?? [:]) else {
      return reject("start_failed", "tripId and serverUrl are needed", nil)
    }
    LocationPermission.shared.ensure { ok in
      guard ok else { return reject("perms", "perms", nil) }
      TripEngine.shared.start(cfg)
      resolve(cfg.tripId)
    }
  }

  @objc(resume:rejecter:)
  func resume(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(TripEngine.shared.resume())
  }

  @objc(stop:rejecter:)
  func stop(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    TripEngine.shared.stop()
    resolve(nil)
  }

  @objc(finish:rejecter:)
  func finish(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    TripEngine.shared.finish()
    resolve(nil)
  }

  @objc(markStation:resolver:rejecter:)
  func markStation(_ station: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                   rejecter reject: @escaping RCTPromiseRejectBlock) {
    TripEngine.shared.markStation(station)
    resolve(nil)
  }

  @objc(status:rejecter:)
  func status(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(TripEngine.shared.statusText())
  }

  /** iOS has no per-app battery saving to turn off; background location keeps the trip alive. */
  @objc(batteryOptimizationIgnored:rejecter:)
  func batteryOptimizationIgnored(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(true)
  }

  @objc(requestIgnoreBatteryOptimization:rejecter:)
  func requestIgnoreBatteryOptimization(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(nil)
  }

  /** A trip file from the server into the app's Documents/TrainDAS folder, which the Files
   *  app shows under On My iPhone › Train DAS. Resolves with the place, as the user sees it. */
  @objc(download:name:resolver:rejecter:)
  func download(_ url: String, name: String, resolver resolve: @escaping RCTPromiseResolveBlock,
                rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let u = URL(string: url) else { return reject("download_failed", "bad address", nil) }
    let safe = name.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
    var req = URLRequest(url: u)
    req.timeoutInterval = 120
    URLSession.shared.downloadTask(with: req) { tmp, res, err in
      if let err { return reject("download_failed", err.localizedDescription, err) }
      let code = (res as? HTTPURLResponse)?.statusCode ?? 0
      guard let tmp, (200..<300).contains(code) else { return reject("download_failed", "HTTP \(code)", nil) }
      do {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("TrainDAS")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent(safe)
        try? FileManager.default.removeItem(at: dest)
        try FileManager.default.moveItem(at: tmp, to: dest)
        resolve("Files › Train DAS › TrainDAS/\(safe)")
      } catch {
        reject("download_failed", error.localizedDescription, error)
      }
    }.resume()
  }
}
