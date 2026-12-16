package uz.traindas.app.live

import org.json.JSONObject

/** From the service to the React Native module (which may not exist while the UI is closed). */
object TripBus {
  interface Sink {
    fun onStatus(status: JSONObject)
    fun onState(state: JSONObject)
  }

  @Volatile var sink: Sink? = null
  @Volatile var lastStatus: JSONObject = JSONObject().put("active", false)
    private set
  @Volatile var lastState: JSONObject? = null
    private set

  fun status(s: JSONObject) {
    lastStatus = s
    sink?.onStatus(s)
  }

  fun state(s: JSONObject) {
    lastState = s
    sink?.onState(s)
  }
}
