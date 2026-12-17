package uz.traindas.app.live

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.GnssStatus
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * GNSS 1 Hz, accelerometer 50 Hz and barometer, packed every 100 ms into one
 * "sensors" packet (schema v1, docs/live-app-plan.md §5). Runs on the service's
 * sensor thread; `onPacket` gets the packet without seq (the store numbers it).
 */
class SensorHub(
  private val ctx: Context,
  private val handler: Handler,
  private val onPacket: (JSONObject) -> Unit,
) : SensorEventListener, LocationListener {
  private val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
  private val imu = JSONArray()
  private var imuStartNs = 0L
  private var baroHpa: Double? = null
  private var newFix: Location? = null
  private var sats = 0
  var fixes = 0L
    private set
  var lastFixElapsedMs = 0L
    private set
  var lastAccuracyM: Float? = null
    private set
  /** GNSS Doppler speed of the last fix (shown while offline) */
  var lastSpeedMps: Float? = null
    private set
  private var running = false

  private val gnssCallback = object : GnssStatus.Callback() {
    override fun onSatelliteStatusChanged(status: GnssStatus) {
      var used = 0
      for (i in 0 until status.satelliteCount) if (status.usedInFix(i)) used++
      sats = used
    }
  }

  private val tick = object : Runnable {
    override fun run() {
      if (!running) return
      emit()
      handler.postDelayed(this, 100)
    }
  }

  @SuppressLint("MissingPermission")
  fun start() {
    if (running) return
    running = true
    sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let {
      sm.registerListener(this, it, 20_000, handler) // 50 Hz
    }
    sm.getDefaultSensor(Sensor.TYPE_PRESSURE)?.let {
      sm.registerListener(this, it, 200_000, handler) // 5 Hz is plenty
    }
    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, handler.looper)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      lm.registerGnssStatusCallback({ r -> handler.post(r) }, gnssCallback)
    } else {
      @Suppress("DEPRECATION")
      lm.registerGnssStatusCallback(gnssCallback, handler)
    }
    handler.postDelayed(tick, 100)
  }

  fun stop() {
    running = false
    handler.removeCallbacks(tick)
    sm.unregisterListener(this)
    runCatching { lm.removeUpdates(this) }
    runCatching { lm.unregisterGnssStatusCallback(gnssCallback) }
  }

  override fun onSensorChanged(e: SensorEvent) {
    when (e.sensor.type) {
      Sensor.TYPE_ACCELEROMETER -> {
        if (imu.length() == 0) imuStartNs = e.timestamp
        if (imu.length() >= 50) return // a stalled tick: keep the packet small
        imu.put(JSONObject().apply {
          put("dt_ms", (e.timestamp - imuStartNs) / 1_000_000)
          put("ax", round4(e.values[0])); put("ay", round4(e.values[1])); put("az", round4(e.values[2]))
        })
      }
      Sensor.TYPE_PRESSURE -> baroHpa = e.values[0].toDouble()
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

  override fun onLocationChanged(location: Location) {
    newFix = location
    fixes++
    lastFixElapsedMs = SystemClock.elapsedRealtime()
    lastAccuracyM = if (location.hasAccuracy()) location.accuracy else null
    lastSpeedMps = if (location.hasSpeed()) location.speed else null
  }

  @Deprecated("Deprecated in Java")
  override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
  override fun onProviderEnabled(provider: String) {}
  override fun onProviderDisabled(provider: String) {}

  private fun emit() {
    val p = JSONObject()
    p.put("type", "sensors")
    p.put("v", 1)
    p.put("t_mono_ms", SystemClock.elapsedRealtime())
    p.put("t_utc_ms", System.currentTimeMillis())
    newFix?.let { p.put("gnss", fixJson(it)); newFix = null }
    baroHpa?.let { p.put("baro_hpa", Math.round(it * 1000) / 1000.0) }
    val samples = JSONArray()
    for (i in 0 until imu.length()) samples.put(imu.get(i))
    while (imu.length() > 0) imu.remove(imu.length() - 1)
    p.put("imu", samples)
    p.put("device", battery())
    onPacket(p)
  }

  private fun fixJson(l: Location) = JSONObject().apply {
    put("t_fix_ms", l.time)
    put("lat", l.latitude)
    put("lon", l.longitude)
    if (l.hasAltitude()) put("alt_m", l.altitude)
    if (l.hasAccuracy()) put("acc_h_m", l.accuracy.toDouble())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && l.hasVerticalAccuracy()) put("acc_v_m", l.verticalAccuracyMeters.toDouble())
    if (l.hasSpeed()) put("spd_mps", l.speed.toDouble())
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && l.hasSpeedAccuracy()) put("spd_acc_mps", l.speedAccuracyMetersPerSecond.toDouble())
    if (l.hasBearing()) put("bearing", l.bearing.toDouble())
    put("sats", sats)
  }

  private var batteryAt = 0L
  private var batteryJson = JSONObject()

  private fun battery(): JSONObject {
    val now = SystemClock.elapsedRealtime()
    if (now - batteryAt > 30_000) {
      batteryAt = now
      val i: Intent? = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
      val level = i?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
      val scale = i?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
      val plugged = i?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
      batteryJson = JSONObject().apply {
        if (level >= 0 && scale > 0) put("battery", Math.round(level * 100.0 / scale) / 100.0)
        put("charging", plugged != 0)
      }
    }
    return batteryJson
  }

  private fun round4(x: Float) = Math.round(x * 10000.0) / 10000.0
}
