package uz.traindas.app.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import java.io.File
import org.json.JSONObject
import uz.traindas.app.MainActivity
import uz.traindas.app.R

/**
 * The trip runs here, not in JavaScript: a foreground service (type location) with a
 * partial wake lock keeps sensors, recorder and link alive with the screen off or the
 * app swiped away. START_STICKY: if Android kills it, it comes back and resumes the
 * same trip from its files.
 */
class TripService : Service(), Link.Listener {
  private lateinit var sensorThread: HandlerThread
  private lateinit var netThread: HandlerThread
  private lateinit var sensorHandler: Handler
  private lateinit var netHandler: Handler
  private var cfg: TripConfig? = null
  private var uz = false // the notification's language (the app's language at the trip start)

  /** English or Uzbek, as the app was set when the trip started. */
  private fun tx(en: String, uzText: String) = if (uz) uzText else en
  private var store: PacketStore? = null
  private var hub: SensorHub? = null
  private var link: Link? = null
  private var wake: PowerManager.WakeLock? = null
  private var lastState: JSONObject? = null
  private var startedMs = 0L
  private var finished = false
  private var finishing = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    sensorThread = HandlerThread("trip-sensors").apply { start() }
    netThread = HandlerThread("trip-net").apply { start() }
    sensorHandler = Handler(sensorThread.looper)
    netHandler = Handler(netThread.looper)
    createChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        stopTrip(finish = false)
        return START_NOT_STICKY
      }
      ACTION_FINISH -> {
        if (cfg == null) {
          stopSelf()
          return START_NOT_STICKY
        }
        finishTrip()
        return START_STICKY
      }
      ACTION_MARK -> {
        val st = intent.getStringExtra(EXTRA_STATION)
        if (st != null) netHandler.post { link?.sendControl(JSONObject().put("type", "mark_station").put("station", st)) }
        return START_STICKY
      }
    }
    // a new trip, or Android restarted us (intent == null): resume the saved one
    val config = intent?.getStringExtra(EXTRA_CONFIG)?.let { TripConfig.fromJson(JSONObject(it)) }
      ?: TripConfig.loadActive(this)
    if (config == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    uz = config.lang == "uz"
    createChannel()
    startForegroundNow("…")
    if (cfg?.tripId != config.tripId) begin(config)
    return START_STICKY
  }

  private fun begin(config: TripConfig) {
    end()
    cfg = config
    finished = false
    finishing = false
    TripConfig.saveActive(this, config)
    startedMs = SystemClock.elapsedRealtime()
    val s = PacketStore(tripDir(this, config.tripId))
    store = s
    File(s.dir, "config.json").writeText(config.toJson().toString())
    wake = (getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "traindas:trip").apply { acquire(6 * 3600 * 1000L) }
    val l = Link(config, s, netHandler, this)
    link = l
    hub = if (config.finishing) null else SensorHub(this, sensorHandler) { packet ->
      packet.put("trip", config.tripId)
      val seq = s.nextSeq()
      packet.put("seq", seq)
      s.append(seq, packet.toString())
      netHandler.post { l.packetStored() }
    }
    finishing = config.finishing
    hub?.start()
    netHandler.post {
      l.start()
      if (config.finishing) l.finishAfterBacklog()
    }
    TripBus.status(statusJson())
    sensorHandler.postDelayed(statusTick, 1000)
  }

  private val statusTick = object : Runnable {
    override fun run() {
      if (cfg == null) return
      TripBus.status(statusJson())
      updateNotification()
      sensorHandler.postDelayed(this, 1000)
    }
  }

  private fun end() {
    sensorHandler.removeCallbacks(statusTick)
    hub?.stop(); hub = null
    val l = link
    link = null
    netHandler.post { l?.stop() }
    store?.flush(); store?.close(); store = null
    wake?.let { if (it.isHeld) it.release() }; wake = null
    cfg = null
  }

  /** Stop the sensors now; the service stays until the laptop has every packet and
   *  answers "finished" (with no link that may be later, so nothing is lost). */
  private fun finishTrip() {
    val c = cfg ?: return
    finishing = true
    TripConfig.saveActive(this, c.copy(finishing = true))
    sensorHandler.post {
      hub?.stop(); hub = null
      store?.flush()
      netHandler.post { link?.finishAfterBacklog() }
    }
  }

  private fun stopTrip(finish: Boolean) {
    end()
    TripConfig.saveActive(this, null)
    TripBus.status(JSONObject().put("active", false).put("finished", finish))
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    end()
    sensorThread.quitSafely()
    netThread.quitSafely()
    super.onDestroy()
  }

  // ── link events (network thread) ──────────────────────────────────────────
  override fun onLinkState(state: String, detail: String?) {
    TripBus.status(statusJson().put("link_detail", detail ?: ""))
  }

  override fun onServerMessage(msg: JSONObject) {
    when (msg.optString("type")) {
      "state" -> {
        lastState = msg
        TripBus.state(msg)
      }
      "finished" -> {
        finished = true
        TripBus.state(msg)
        // the trip is closed on the laptop; files stay on the phone
        sensorHandler.post { stopTrip(finish = true) }
      }
    }
  }

  fun statusJson(): JSONObject {
    val c = cfg
    val s = store
    val h = hub
    val now = SystemClock.elapsedRealtime()
    return JSONObject().apply {
      put("active", c != null)
      put("trip", c?.tripId ?: JSONObject.NULL)
      put("server", c?.serverUrl ?: JSONObject.NULL)
      put("link", link?.state ?: "idle")
      put("seq", s?.lastSeq ?: 0)
      put("acked", s?.acked ?: 0)
      put("pending", s?.pending() ?: 0)
      put("bytes", s?.sizeBytes() ?: 0)
      put("fixes", h?.fixes ?: 0)
      put("fix_age_s", if (h == null || h.lastFixElapsedMs == 0L) JSONObject.NULL else (now - h.lastFixElapsedMs) / 1000.0)
      put("accuracy_m", h?.lastAccuracyM?.toDouble() ?: JSONObject.NULL)
      put("gps_speed_kmh", h?.lastSpeedMps?.let { Math.round(it * 36.0) / 10.0 } ?: JSONObject.NULL)
      put("running_s", if (c == null) 0 else (now - startedMs) / 1000)
      put("finished", finished)
      put("finishing", finishing && !finished)
    }
  }

  // ── notification ──────────────────────────────────────────────────────────
  private fun createChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val ch = NotificationChannel(CHANNEL, tx("Trip recording", "Safar yozuvi"), NotificationManager.IMPORTANCE_LOW)
      (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(ch)
    }
  }

  private fun notification(text: String): Notification {
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val stop = PendingIntent.getService(this, 1, Intent(this, TripService::class.java).setAction(ACTION_STOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(tx("Recording the trip", "Safar yozilmoqda"))
      .setContentText(text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(open)
      .addAction(0, tx("Stop", "To'xtatish"), stop)
      .build()
  }

  private fun startForegroundNow(text: String) {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
    ServiceCompat.startForeground(this, NOTIF_ID, notification(text), type)
  }

  private fun updateNotification() {
    val st = lastState
    val link = link?.state ?: "idle"
    val parts = mutableListOf<String>()
    st?.optJSONObject("next_stop")?.let { parts.add("${it.optString("name")} ${it.optInt("dist_m")} m") }
    st?.optDouble("speed_kmh")?.takeIf { !it.isNaN() }?.let { parts.add("${it.toInt()} ${tx("km/h", "km/soat")}") }
    parts.add(if (link == "connected") "✓" else "⨯ $link")
    parts.add("${store?.pending() ?: 0}")
    (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID, notification(parts.joinToString(" · ")))
  }

  companion object {
    const val CHANNEL = "trip"
    const val NOTIF_ID = 7
    const val ACTION_STOP = "uz.traindas.app.STOP"
    const val ACTION_FINISH = "uz.traindas.app.FINISH"
    const val ACTION_MARK = "uz.traindas.app.MARK"
    const val EXTRA_CONFIG = "config"
    const val EXTRA_STATION = "station"

    fun tripDir(ctx: Context, tripId: String) = File(File(ctx.filesDir, "trips"), tripId)
  }
}
