package uz.traindas.app.live

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.uimanager.ViewManager
import org.json.JSONObject

/** JS side: NativeModules.TripRecorder (app/src/native/trip.ts). Events: TripStatus, TripState. */
class TripModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx), TripBus.Sink {
  override fun getName() = "TripRecorder"

  override fun initialize() {
    super.initialize()
    TripBus.sink = this
  }

  override fun invalidate() {
    if (TripBus.sink === this) TripBus.sink = null
    super.invalidate()
  }

  private fun emit(name: String, json: JSONObject) {
    if (ctx.hasActiveReactInstance()) ctx.emitDeviceEvent(name, json.toString())
  }

  override fun onStatus(status: JSONObject) = emit("TripStatus", status)
  override fun onState(state: JSONObject) = emit("TripState", state)

  @ReactMethod
  fun start(config: ReadableMap, promise: Promise) {
    try {
      val cfg = TripConfig(
        tripId = config.getString("tripId") ?: error("tripId"),
        serverUrl = config.getString("serverUrl") ?: error("serverUrl"),
        mode = if (config.hasKey("mode")) config.getString("mode") ?: "real" else "real",
        direction = if (config.hasKey("direction")) config.getString("direction")?.takeIf { it == "up" || it == "down" } else null,
        run = if (config.hasKey("run")) config.getString("run")?.ifBlank { null } else null,
        phoneFromFrontM = if (config.hasKey("phoneFromFrontM")) config.getDouble("phoneFromFrontM") else 0.0,
        lang = if (config.hasKey("lang") && config.getString("lang") == "uz") "uz" else "en",
      )
      val i = Intent(ctx, TripService::class.java).putExtra(TripService.EXTRA_CONFIG, cfg.toJson().toString())
      ContextCompat.startForegroundService(ctx, i)
      promise.resolve(cfg.tripId)
    } catch (e: Exception) {
      promise.reject("start_failed", e.message, e)
    }
  }

  /** A trip that was not finished or stopped but whose service is gone (phone restart,
   *  app update): start the service again; it resumes the saved trip from its files. */
  @ReactMethod
  fun resume(promise: Promise) {
    if (TripConfig.loadActive(ctx) == null) return promise.resolve(false)
    try {
      ContextCompat.startForegroundService(ctx, Intent(ctx, TripService::class.java))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("resume_failed", e.message, e)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    ctx.startService(Intent(ctx, TripService::class.java).setAction(TripService.ACTION_STOP))
    promise.resolve(null)
  }

  @ReactMethod
  fun finish(promise: Promise) {
    ctx.startService(Intent(ctx, TripService::class.java).setAction(TripService.ACTION_FINISH))
    promise.resolve(null)
  }

  @ReactMethod
  fun markStation(station: String, promise: Promise) {
    ctx.startService(Intent(ctx, TripService::class.java).setAction(TripService.ACTION_MARK)
      .putExtra(TripService.EXTRA_STATION, station))
    promise.resolve(null)
  }

  @ReactMethod
  fun status(promise: Promise) {
    val out = JSONObject().put("status", TripBus.lastStatus).put("state", TripBus.lastState ?: JSONObject.NULL)
    TripConfig.loadActive(ctx)?.let { out.put("config", it.toJson()) }
    promise.resolve(out.toString())
  }

  /** A trip file from the laptop into the phone's Download/TrainDAS folder (MediaStore,
   *  no storage permission on Android 10+). Resolves with the place, as the user sees it. */
  @ReactMethod
  fun download(url: String, name: String, promise: Promise) {
    Thread {
      try {
        val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val res = okhttp3.OkHttpClient.Builder()
          .connectTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
          .readTimeout(120, java.util.concurrent.TimeUnit.SECONDS)
          .build()
          .newCall(okhttp3.Request.Builder().url(url).build()).execute()
        res.use {
          if (!it.isSuccessful) throw IllegalStateException("HTTP ${it.code}")
          val body = it.body ?: throw IllegalStateException("empty answer")
          val mime = if (safe.endsWith(".csv")) "text/csv" else "application/octet-stream"
          if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
            val values = android.content.ContentValues().apply {
              put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, safe)
              put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
              put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, "Download/TrainDAS")
            }
            val uri = ctx.contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              ?: throw IllegalStateException("no Downloads folder")
            ctx.contentResolver.openOutputStream(uri)!!.use { out -> body.byteStream().copyTo(out) }
            promise.resolve("Download/TrainDAS/$safe")
          } else {
            val dir = java.io.File(ctx.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS), "TrainDAS")
            dir.mkdirs()
            val f = java.io.File(dir, safe)
            f.outputStream().use { out -> body.byteStream().copyTo(out) }
            promise.resolve(f.absolutePath)
          }
        }
      } catch (e: Exception) {
        promise.reject("download_failed", e.message ?: e.javaClass.simpleName, e)
      }
    }.start()
  }

  @ReactMethod
  fun batteryOptimizationIgnored(promise: Promise) {
    val pm = ctx.getSystemService(PowerManager::class.java)
    promise.resolve(pm.isIgnoringBatteryOptimizations(ctx.packageName))
  }

  @SuppressLint("BatteryLife")
  @ReactMethod
  fun requestIgnoreBatteryOptimization(promise: Promise) {
    val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { ctx.startActivity(i) }
      .onFailure {
        ctx.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    promise.resolve(null)
  }

  // required by NativeEventEmitter on the JS side
  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Double) {}
}

class TripPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(TripModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
