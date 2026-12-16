package uz.traindas.app.live

import android.os.Handler
import android.os.SystemClock
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

/**
 * The WebSocket to the laptop. On every (re)connect: hello -> the laptop's ack ->
 * start_trip -> resend everything after the ack -> live packets. Reconnects with
 * backoff 1, 2, 5, 10 s; a ping every 5 s; a link silent for 15 s is dropped.
 * All state changes happen on the service's network thread (`handler`).
 */
class Link(
  private val cfg: TripConfig,
  private val store: PacketStore,
  private val handler: Handler,
  private val listener: Listener,
) {
  interface Listener {
    fun onLinkState(state: String, detail: String?)
    fun onServerMessage(msg: JSONObject)
  }

  private val client = OkHttpClient.Builder()
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.SECONDS)
    .build()
  private var ws: WebSocket? = null
  private var ready = false // hello answered, backlog being sent or sent
  private var sentUpTo = 0L // highest seq handed to this socket
  private var lastHeardMs = 0L
  private var attempt = 0
  private var stopped = false
  private var generation = 0
  private val pendingControl = ArrayDeque<JSONObject>() // mark_station
  private var finishing = false // send "finish" once every stored packet is on the wire
  var state = "idle"
    private set

  private val backoffMs = longArrayOf(1000, 2000, 5000, 10000)

  fun start() {
    stopped = false
    connect()
    handler.postDelayed(keepAlive, 5000)
  }

  fun stop() {
    stopped = true
    handler.removeCallbacks(keepAlive)
    ws?.close(1000, "stop")
    ws = null
    setState("idle", null)
  }

  /** A new packet is on disk: send it now if the link is up. */
  fun packetStored() {
    if (ready) pump()
  }

  /** Control messages are kept until a connected socket takes them. */
  fun sendControl(msg: JSONObject) {
    pendingControl.addLast(msg)
    if (ready) flushControl()
  }

  /** Finish after the backlog: the laptop must have every packet before it closes the trip.
   *  Sent again on each new socket until the laptop says "finished" (it is idempotent there). */
  fun finishAfterBacklog() {
    finishing = true
    if (ready) pump()
  }

  private fun setState(s: String, detail: String?) {
    state = s
    listener.onLinkState(s, detail)
  }

  private fun connect() {
    if (stopped) return
    val gen = ++generation
    ready = false
    lastHeardMs = SystemClock.elapsedRealtime() // the silence clock starts at the dial
    setState("connecting", cfg.serverUrl)
    val req = Request.Builder().url(cfg.serverUrl).build()
    ws = client.newWebSocket(req, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        handler.post {
          if (gen != generation) return@post
          lastHeardMs = SystemClock.elapsedRealtime()
          webSocket.send(JSONObject().apply {
            put("type", "hello"); put("v", 1); put("trip", cfg.tripId); put("last_seq", store.lastSeq)
          }.toString())
          setState("handshake", null)
        }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        handler.post {
          if (gen != generation) return@post
          lastHeardMs = SystemClock.elapsedRealtime()
          val msg = runCatching { JSONObject(text) }.getOrNull() ?: return@post
          when (msg.optString("type")) {
            "ack" -> {
              store.ack(msg.optLong("seq", 0))
              if (!ready) {
                // first ack on this socket: start the trip again and resend after it
                ready = true
                attempt = 0
                sentUpTo = store.acked
                webSocket.send(cfg.startMessage().toString())
                setState("connected", null)
                flushControl()
                pump()
              }
            }
            "error" -> listener.onLinkState("server_error", msg.optString("error"))
          }
          listener.onServerMessage(msg)
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        // the laptop closed it (after an error, or shutting down): answer and reconnect now;
        // without this the socket waits half-closed and nothing more happens
        webSocket.close(1000, null)
        handler.post { if (gen == generation) retry("closed by laptop: $code $reason") }
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        handler.post { if (gen == generation) retry("closed: $reason") }
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        handler.post { if (gen == generation) retry(t.message ?: t.javaClass.simpleName) }
      }
    })
  }

  private fun retry(why: String) {
    generation++ // late callbacks of the old socket are ignored from here
    ready = false
    ws?.cancel()
    ws = null
    if (stopped) return
    val delay = backoffMs[minOf(attempt, backoffMs.size - 1)]
    attempt++
    setState("offline", "$why; retry in ${delay / 1000} s")
    handler.postDelayed({ if (!stopped && ws == null) connect() }, delay)
  }

  /** Send stored packets after what this socket already got, in chunks. */
  private fun pump() {
    val s = ws ?: return
    while (ready) {
      // OkHttp queues up to 16 MB; keep well below so a slow link cannot overflow it
      if (s.queueSize() > 2 * 1024 * 1024) {
        handler.postDelayed({ pump() }, 200)
        return
      }
      val batch = store.after(sentUpTo, 200)
      if (batch.isEmpty()) {
        if (finishing && sentUpTo >= store.lastSeq) s.send(JSONObject().put("type", "finish").toString())
        return
      }
      for (line in batch) {
        if (!s.send(line)) return
        sentUpTo = JSONObject(line).optLong("seq", sentUpTo)
      }
    }
  }

  private fun flushControl() {
    val s = ws ?: return
    while (pendingControl.isNotEmpty()) {
      if (!s.send(pendingControl.first().toString())) return
      pendingControl.removeFirst()
    }
  }

  private val keepAlive = object : Runnable {
    override fun run() {
      if (stopped) return
      val s = ws
      if (s != null) {
        val silentMs = SystemClock.elapsedRealtime() - lastHeardMs
        if (silentMs > 15_000 && (state != "connecting" || silentMs > 30_000)) {
          retry("no answer for ${silentMs / 1000} s") // dead link: drop it and dial again
        } else if (ready) {
          s.send(JSONObject().apply { put("type", "ping"); put("t", System.currentTimeMillis()) }.toString())
        }
      }
      handler.postDelayed(this, 5000)
    }
  }
}
