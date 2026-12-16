package uz.traindas.app.live

import android.content.Context
import org.json.JSONObject

/** What a trip needs to run; kept in preferences so the service can resume after a kill. */
data class TripConfig(
  val tripId: String,
  val serverUrl: String, // ws://192.168.43.10:8000/ws/phone
  val mode: String = "real", // real | record
  val direction: String? = null, // up | down | null = detect
  val run: String? = null, // timetable run id, null = detect
  val phoneFromFrontM: Double = 0.0,
  val finishing: Boolean = false, // the driver pressed finish; only the backlog is left to send
  val lang: String = "en", // en | uz, for the notification
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("tripId", tripId)
    put("serverUrl", serverUrl)
    put("mode", mode)
    put("direction", direction ?: JSONObject.NULL)
    put("run", run ?: JSONObject.NULL)
    put("phoneFromFrontM", phoneFromFrontM)
    put("finishing", finishing)
    put("lang", lang)
  }

  /** The start_trip message sent after every hello (the server treats it as idempotent). */
  fun startMessage(): JSONObject = JSONObject().apply {
    put("type", "start_trip")
    put("v", 1)
    put("trip", tripId)
    put("mode", mode)
    if (direction != null) put("direction", direction)
    if (run != null) put("run", run)
    put("phone_from_front_m", phoneFromFrontM)
  }

  companion object {
    private const val PREFS = "trip"
    private const val KEY = "active"

    fun fromJson(o: JSONObject) = TripConfig(
      tripId = o.getString("tripId"),
      serverUrl = o.getString("serverUrl"),
      mode = o.optString("mode", "real"),
      direction = o.optString("direction").takeIf { it == "up" || it == "down" },
      run = if (o.isNull("run")) null else o.optString("run").ifBlank { null },
      phoneFromFrontM = o.optDouble("phoneFromFrontM", 0.0),
      finishing = o.optBoolean("finishing", false),
      lang = if (o.optString("lang") == "uz") "uz" else "en",
    )

    fun saveActive(ctx: Context, cfg: TripConfig?) {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().apply {
        if (cfg == null) remove(KEY) else putString(KEY, cfg.toJson().toString())
      }.commit()
    }

    fun loadActive(ctx: Context): TripConfig? =
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)?.let {
        runCatching { fromJson(JSONObject(it)) }.getOrNull()
      }
  }
}
