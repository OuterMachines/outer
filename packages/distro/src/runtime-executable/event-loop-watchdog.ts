import {
  STATEMENT_TRAIL_TIMES,
  STATEMENT_TRAIL_WORDS,
  statementTrail,
  watchFiberSlices,
} from "@outer/effect-sqlite-bun"
import { Duration, Effect, Option, Schedule, Schema } from "effect"
import * as Log from "#outer/util/log"

export const EVENT_LOOP_STALL_BOUND = Duration.seconds(60)

const BEAT_MS = 250
const HELD_REPORT_FLOOR = Duration.seconds(1)
const HELD_NOTICES = [Duration.seconds(10), Duration.seconds(30)]
const SUSPENDED_TICK_MS = 2_000
const WATCHDOG_SERVICE = "event-loop-watchdog"
const DARWIN_SYSTEM_LIBRARY = "/usr/lib/libSystem.B.dylib"
const DARWIN_PROC_PIDLISTTHREADIDS = 28
const DARWIN_PROC_PIDTHREADID64INFO = 15
const DARWIN_PROC_THREADINFO_BYTES = 112
const LINUX_TICK_MS = 10

const HeldReportSchema = Schema.Struct({
  kind: Schema.Literal("held"),
  message: Schema.String,
  fields: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
  ),
})
const decodeHeldReport = Schema.decodeUnknownOption(HeldReportSchema)

const watchdogWorkerSource = `
import { dlopen, FFIType, ptr } from "bun:ffi"
import { readFileSync } from "node:fs"
const LABELS_KEPT = 8192
const SAMPLES_REPORTED = 3
const SAMPLE_LABEL_LENGTH = 160
const THREAD_STATES = ["unknown", "running", "stopped", "waiting", "uninterruptible", "halted"]
const LINUX_THREAD_STATES = { R: "running", S: "waiting", D: "uninterruptible", T: "stopped", t: "stopped", Z: "halted" }
const darwinMainThread = () => {
  const system = dlopen(settings.systemLibrary, {
    proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  })
  const ids = new BigUint64Array(4096)
  const listed = system.symbols.proc_pidinfo(process.pid, settings.threadIdsFlavor, 0n, ptr(ids), ids.byteLength)
  let main = null
  for (let index = 0; index < listed / 8; index += 1)
    if (ids[index] !== 0n && (main === null || ids[index] < main)) main = ids[index]
  if (main === null) return null
  const info = new DataView(new ArrayBuffer(settings.threadInfoBytes))
  return () => {
    const read = system.symbols.proc_pidinfo(process.pid, settings.threadInfoFlavor, main, ptr(info), settings.threadInfoBytes)
    if (read !== settings.threadInfoBytes) return null
    return {
      cpuMs: Number(info.getBigUint64(0, true) + info.getBigUint64(8, true)) / 1e6,
      state: THREAD_STATES[info.getInt32(24, true)] ?? "unknown",
    }
  }
}
const linuxMainThread = () => () => {
  const stat = readFileSync("/proc/self/task/" + process.pid + "/stat", "utf8")
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  return {
    cpuMs: (Number(fields[11]) + Number(fields[12])) * settings.linuxTickMs,
    state: LINUX_THREAD_STATES[fields[0]] ?? fields[0],
  }
}
let readMainThread = () => null
const mainThread = () => {
  try {
    return readMainThread()
  } catch {
    return null
  }
}
const labels = new Map()
let settings = null
let beats = null
let beatTimes = null
let words = null
let times = null
const keepLabel = (id, label) => {
  labels.delete(id)
  labels.set(id, label.replace(/\\s+/g, " ").trim())
  if (labels.size > LABELS_KEPT) labels.delete(labels.keys().next().value)
}
const labelOf = (id) => (id === 0 ? "none" : (labels.get(id) ?? "unknown"))
const usage = () => {
  const used = process.resourceUsage()
  return {
    cpu: used.userCPUTime + used.systemCPUTime,
    majorFaults: used.majorPageFault,
    reads: used.fsRead,
    writes: used.fsWrite,
    main: mainThread(),
  }
}
const slice = { count: -1, since: 0 }
const noteSlice = () => {
  const count = words[settings.words.fiberSlices]
  if (count === slice.count) return
  slice.count = count
  slice.since = Date.now()
}
const readTrail = () => {
  const w = settings.words
  const t = settings.times
  let sequence = Atomics.load(words, w.sequence)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const trail = {
      sequence,
      statement: words[w.statement],
      work: words[w.work],
      database: words[w.database],
      rows: words[w.rows],
      fiber: words[w.fiber],
      fiberSlices: words[w.fiberSlices],
      startedAt: times[t.startedAt],
      endedAt: times[t.endedAt],
    }
    const after = Atomics.load(words, w.sequence)
    if (after === sequence) return trail
    sequence = after
  }
  return null
}
const seconds = (ms) => Math.round(ms / 100) / 10
const describe = (trail) =>
  (trail.sequence % 2 === 1 ? "in " : "after ") +
  "[" + labelOf(trail.statement).slice(0, SAMPLE_LABEL_LENGTH) + "] for [" +
  labelOf(trail.work).slice(0, SAMPLE_LABEL_LENGTH) + "]"
const sample = (hold) => {
  const used = usage()
  const trail = readTrail()
  hold.last = { at: Date.now(), used, trail }
  if (used.main !== null) hold.states.set(used.main.state, (hold.states.get(used.main.state) ?? 0) + 1)
  if (trail === null) return
  const fiber = trail.fiber === 0 ? "none" : labelOf(trail.fiber).slice(0, SAMPLE_LABEL_LENGTH)
  hold.fibers.set(fiber, (hold.fibers.get(fiber) ?? 0) + 1)
  const key = describe(trail)
  hold.samples.set(key, (hold.samples.get(key) ?? 0) + 1)
  hold.sampled += 1
}
const tally = (counts, sampled) =>
  [...counts]
    .sort((left, right) => right[1] - left[1])
    .slice(0, SAMPLES_REPORTED)
    .map(([key, count]) => count + "/" + sampled + " " + key)
    .join(" | ")
const report = (hold, heldMs) => {
  const last = hold.last ?? { at: Date.now(), used: usage(), trail: readTrail() }
  const end = last.used
  const trail = last.trail
  const fields = {
    heldSeconds: seconds(heldMs),
    processCpuSeconds: seconds((end.cpu - hold.usage.cpu) / 1000),
    majorPageFaults: end.majorFaults - hold.usage.majorFaults,
    blocksRead: end.reads - hold.usage.reads,
    blocksWritten: end.writes - hold.usage.writes,
  }
  if (end.main !== null && hold.usage.main !== null) {
    fields.mainThreadCpuSeconds = seconds(end.main.cpuMs - hold.usage.main.cpuMs)
    fields.mainThreadStates = [...hold.states].map(([state, count]) => state + " " + count).join(", ")
  }
  if (trail !== null && trail.sequence > 0) {
    const inStatement = trail.sequence % 2 === 1
    fields.statementsRun = Math.max(0, Math.floor((trail.sequence - hold.sequence) / 2))
    fields.inStatement = inStatement
    fields.statement = labelOf(trail.statement)
    fields.statementWork = labelOf(trail.work)
    fields.statementDatabase = labelOf(trail.database)
    if (inStatement) fields.statementSeconds = seconds(last.at - trail.startedAt)
    else {
      fields.statementEndedSecondsAgo = seconds(last.at - trail.endedAt)
      fields.statementRows = trail.rows
    }
  }
  if (trail !== null) {
    fields.runningFiber = trail.fiber === 0 ? "none" : labelOf(trail.fiber)
    if (trail.fiber !== 0 && trail.fiberSlices === slice.count) fields.runningFiberSeconds = seconds(last.at - slice.since)
  }
  fields.samples = tally(hold.samples, hold.sampled)
  fields.fiberSamples = tally(hold.fibers, hold.sampled)
  return fields
}
const write = (level, message, fields) => {
  const now = new Date()
  if (settings.format === "json") {
    process.stderr.write(
      JSON.stringify({ service: settings.service, ...fields, ts: now.toISOString(), level, msg: message }) + "\\n",
    )
    return
  }
  const pairs = Object.entries({ service: settings.service, ...fields })
    .map(([key, value]) => key + "=" + String(value))
    .join(" ")
  process.stderr.write(
    level.padEnd(5) + " " + now.toISOString().slice(0, -1) + " +0ms " + pairs + " " + message + "\\n",
  )
}
const start = () => {
  let seen = Atomics.load(beats, 0)
  let seenBeatAt = beatTimes[0]
  let seenAt = performance.now()
  let tickedAt = seenAt
  let usedAtBeat = usage()
  let hold = null
  setInterval(() => {
    const now = performance.now()
    const missedMs = now - tickedAt - settings.checkMs
    tickedAt = now
    if (missedMs > 0) seenAt += missedMs
    if (hold !== null && missedMs > settings.suspendedTickMs) hold.suspendedMs += missedMs
    const current = Atomics.load(beats, 0)
    if (hold === null) noteSlice()
    if (current !== seen) {
      const beatAt = beatTimes[0]
      if (hold !== null) {
        const heldMs = beatAt - seenBeatAt - settings.beatMs - hold.suspendedMs
        if (heldMs >= settings.floorMs)
          postMessage({
            kind: "held",
            message:
              "Outer's gateway main thread was held for " + seconds(heldMs) + " seconds and answers again.",
            fields: report(hold, heldMs),
          })
      }
      hold = null
      seen = current
      seenBeatAt = beatAt
      seenAt = now
      usedAtBeat = usage()
      return
    }
    const heldMs = now - seenAt
    if (heldMs < settings.lateMs) return
    if (hold === null) {
      const trail = readTrail()
      hold = {
        usage: usedAtBeat,
        sequence: trail === null ? 0 : trail.sequence - (trail.sequence % 2),
        samples: new Map(),
        fibers: new Map(),
        states: new Map(),
        last: null,
        sampled: 0,
        noticed: 0,
        suspendedMs: 0,
      }
    }
    sample(hold)
    if (hold.noticed < settings.noticesMs.length && heldMs >= settings.noticesMs[hold.noticed]) {
      hold.noticed += 1
      write(
        "WARN",
        "Outer's gateway has not answered for " + Math.round(heldMs / 1000) + " seconds because its main thread is held.",
        report(hold, heldMs),
      )
    }
    if (heldMs < settings.boundMs) return
    write(
      "ERROR",
      "Outer's gateway did not answer for " + Math.round(settings.boundMs / 1000) + " seconds, so it is exiting to be restarted.",
      report(hold, heldMs),
    )
    process.kill(process.pid, "SIGKILL")
  }, settings.checkMs)
}
self.onmessage = (event) => {
  const message = event.data
  if (message.kind === "label") {
    keepLabel(message.id, message.label)
    return
  }
  if (message.kind !== "start") return
  settings = message
  beats = new Int32Array(message.heartbeat, 0, 1)
  beatTimes = new Float64Array(message.heartbeat, 8, 1)
  words = new Int32Array(message.trail, 0, 7)
  times = new Float64Array(message.trail, message.times.offset, 2)
  for (const [id, label] of message.labels) keepLabel(id, label)
  try {
    if (process.platform === "darwin") readMainThread = darwinMainThread() ?? readMainThread
    else if (process.platform === "linux") readMainThread = linuxMainThread()
  } catch {}
  start()
}
`

export function watchEventLoop(bound: Duration.Duration) {
  return Effect.gen(function* () {
    const boundMs = Duration.toMillis(bound)
    const beatMs = Math.max(10, Math.min(BEAT_MS, Math.floor(boundMs / 4)))
    const heartbeat = new SharedArrayBuffer(16)
    const beats = new Int32Array(heartbeat, 0, 1)
    const beatTimes = new Float64Array(heartbeat, 8, 1)
    const log = Log.create({ service: WATCHDOG_SERVICE })
    const beat = () => {
      beatTimes[0] = Date.now()
      Atomics.add(beats, 0, 1)
    }
    beat()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const worker = new Worker(
          URL.createObjectURL(
            new Blob([watchdogWorkerSource], {
              type: "application/javascript",
            }),
          ),
        )
        worker.addEventListener("message", (event: MessageEvent) => {
          const held = decodeHeldReport(event.data)
          if (Option.isSome(held))
            log.warn(held.value.message, held.value.fields)
        })
        worker.postMessage({
          kind: "start",
          service: WATCHDOG_SERVICE,
          format: Log.logFormatFromEnv(process.env.OUTER_LOG_FORMAT),
          heartbeat,
          trail: statementTrail.buffer,
          words: STATEMENT_TRAIL_WORDS,
          times: STATEMENT_TRAIL_TIMES,
          labels: statementTrail.labels(),
          boundMs,
          beatMs,
          checkMs: beatMs,
          lateMs: 2 * beatMs + beatMs,
          floorMs: Math.min(Duration.toMillis(HELD_REPORT_FLOOR), boundMs),
          noticesMs: HELD_NOTICES.map(Duration.toMillis).filter(
            (noticeMs) => noticeMs < boundMs,
          ),
          suspendedTickMs: SUSPENDED_TICK_MS,
          systemLibrary: DARWIN_SYSTEM_LIBRARY,
          threadIdsFlavor: DARWIN_PROC_PIDLISTTHREADIDS,
          threadInfoFlavor: DARWIN_PROC_PIDTHREADID64INFO,
          threadInfoBytes: DARWIN_PROC_THREADINFO_BYTES,
          linuxTickMs: LINUX_TICK_MS,
        })
        const stopLabels = statementTrail.onLabel((id, label) =>
          worker.postMessage({ kind: "label", id, label }),
        )
        const stopFiberSlices = watchFiberSlices()
        return { worker, stopLabels, stopFiberSlices }
      }),
      ({ worker, stopLabels, stopFiberSlices }) =>
        Effect.sync(() => {
          stopFiberSlices()
          stopLabels()
          worker.terminate()
        }),
    )
    yield* Effect.sync(beat).pipe(
      Effect.repeat(Schedule.spaced(Duration.millis(beatMs))),
      Effect.forkScoped,
    )
  })
}
