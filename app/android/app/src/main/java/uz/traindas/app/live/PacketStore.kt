package uz.traindas.app.live

import java.io.BufferedWriter
import java.io.File
import java.io.FileWriter
import org.json.JSONObject

/**
 * Every packet is written to disk before it is sent (packets.jsonl, one per line, in
 * sequence order). The laptop acknowledges the highest sequence number it has stored;
 * everything after it is resent on reconnect, from memory or, after a restart of the
 * service, from the file. Nothing is deleted here: the file is the phone's own copy
 * of the trip.
 */
class PacketStore(val dir: File) {
  private val file = File(dir, "packets.jsonl")
  private val ackFile = File(dir, "acked.txt")
  private val writer: BufferedWriter
  private val unacked = ArrayDeque<Pair<Long, String>>()
  var lastSeq: Long = 0
    private set
  var acked: Long = 0
    private set
  private var linesSinceFlush = 0

  init {
    dir.mkdirs()
    acked = runCatching { ackFile.readText().trim().toLong() }.getOrDefault(0L)
    if (file.isFile) {
      // resume: the last sequence number, and what the laptop has not confirmed yet
      file.forEachLine { line ->
        val seq = seqOf(line) ?: return@forEachLine
        lastSeq = maxOf(lastSeq, seq)
        if (seq > acked) keep(seq, line)
      }
    }
    writer = BufferedWriter(FileWriter(file, true), 64 * 1024)
  }

  private fun seqOf(line: String): Long? =
    runCatching { JSONObject(line).optLong("seq", -1L) }.getOrNull()?.takeIf { it > 0 }

  private fun keep(seq: Long, line: String) {
    unacked.addLast(seq to line)
    while (unacked.size > MAX_IN_MEMORY) unacked.removeFirst() // still on disk
  }

  @Synchronized
  fun nextSeq(): Long = ++lastSeq

  @Synchronized
  fun append(seq: Long, line: String) {
    writer.write(line)
    writer.write("\n")
    keep(seq, line)
    if (++linesSinceFlush >= 10) flush() // at most 1 s of data in the buffer
  }

  @Synchronized
  fun flush() {
    writer.flush()
    linesSinceFlush = 0
  }

  @Synchronized
  fun ack(seq: Long) {
    if (seq <= acked) return
    acked = minOf(seq, lastSeq)
    while (unacked.isNotEmpty() && unacked.first().first <= acked) unacked.removeFirst()
    runCatching { ackFile.writeText(acked.toString()) }
  }

  /** Packets after `after`, oldest first; reads the file for what memory no longer holds. */
  @Synchronized
  fun after(after: Long, limit: Int): List<String> {
    val out = ArrayList<String>()
    val firstInMemory = unacked.firstOrNull()?.first ?: (lastSeq + 1)
    if (after + 1 < firstInMemory) {
      flush()
      file.bufferedReader().useLines { lines ->
        for (line in lines) {
          val seq = seqOf(line) ?: continue
          if (seq > after && seq < firstInMemory) {
            out.add(line)
            if (out.size >= limit) return out
          }
        }
      }
    }
    for ((seq, line) in unacked) {
      if (seq > after) {
        out.add(line)
        if (out.size >= limit) break
      }
    }
    return out
  }

  fun pending(): Long = lastSeq - acked

  fun sizeBytes(): Long = file.length()

  @Synchronized
  fun close() {
    runCatching { writer.flush(); writer.close() }
  }

  companion object {
    const val MAX_IN_MEMORY = 36_000 // one hour at 10 packets per second
  }
}
