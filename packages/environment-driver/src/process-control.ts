import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { observeLocalProcessBirth } from "@outer/services/host-process"
import { Clock, Duration, Effect, Predicate, Result, Semaphore } from "effect"
import {
  DriverError,
  driverError,
  MAX_FRAME_BYTES,
} from "#environment-driver/contracts"
import { spawnDriverChild, terminateChild } from "#environment-driver/processes"
import * as Crypto from "@outer/utils/crypto"

const PROCESS_READ_BOUND = Duration.seconds(30)
const PROCESS_READ_PAUSE = Duration.millis(250)

export type ProcessReadFailed = (failure: {
  readonly code: string
  readonly message: string
}) => Effect.Effect<void>

type OwnedProcess = {
  readonly processId: string
  readonly pid: number
  readonly parentPid: number
  readonly birthIdentity: string
}

const processTable = Effect.scoped(
  Effect.gen(function* () {
    const child = yield* spawnDriverChild(
      { executable: "/bin/ps", args: ["-axo", "pid=,ppid="], cwd: "/" },
      [],
    )
    yield* Effect.addFinalizer(() => terminateChild(child).pipe(Effect.orDie))
    const output = yield* Effect.callback<
      string,
      ReturnType<typeof driverError>
    >((resume) => {
      let text = ""
      const data = (chunk: Buffer) => {
        text += chunk.toString("utf8")
        if (Buffer.byteLength(text) > MAX_FRAME_BYTES)
          resume(
            Effect.fail(
              driverError(
                "limit_exceeded",
                "The process table exceeds one MiB.",
              ),
            ),
          )
      }
      const end = () => resume(Effect.succeed(text))
      const error = () =>
        resume(
          Effect.fail(
            driverError(
              "unavailable",
              "The owned process tree could not be read.",
            ),
          ),
        )
      child.stdout.on("data", data)
      child.stdout.on("end", end)
      child.stdout.on("error", error)
      return Effect.sync(() => {
        child.stdout.off("data", data)
        child.stdout.off("end", end)
        child.stdout.off("error", error)
      })
    }).pipe(Effect.timeout("5 seconds"))
    return output.split("\n").flatMap((line) => {
      const [pid, parentPid] = line.trim().split(/\s+/u).map(Number)
      return pid !== undefined &&
        parentPid !== undefined &&
        Number.isSafeInteger(pid) &&
        pid > 1 &&
        Number.isSafeInteger(parentPid) &&
        parentPid > 0
        ? [{ pid, parentPid }]
        : []
    })
  }),
)

type CarriedProcess = OwnedProcess

export function makeProcessControl(
  gateway: ChildProcessWithoutNullStreams,
  carried: ReadonlyArray<CarriedProcess> = [],
) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const serial = yield* Semaphore.make(1)
    let owned = new Map<number, OwnedProcess>()
    const earlier: Array<CarriedProcess> = []
    for (const process of carried)
      if (
        process.parentPid !== gateway.pid &&
        (yield* observeLocalProcessBirth(process.pid).pipe(
          Effect.orElseSucceed(() => null),
        )) === process.birthIdentity
      )
        earlier.push(process)
    owned = new Map(earlier.map((process) => [process.pid, process]))
    const list = Effect.gen(function* () {
      if (
        gateway.exitCode !== null ||
        gateway.signalCode !== null ||
        gateway.pid === undefined
      )
        return {
          observedAt: yield* Clock.currentTimeMillis,
          truncated: false,
          processes: [],
        }
      const birth = yield* observeLocalProcessBirth(gateway.pid)
      const rows = yield* processTable
      if (!rows.some((row) => row.pid === gateway.pid))
        return yield* driverError(
          "unavailable",
          "The process table did not contain the owned Gateway.",
        )
      if (
        birth === null ||
        birth !== (yield* observeLocalProcessBirth(gateway.pid)) ||
        gateway.exitCode !== null ||
        gateway.signalCode !== null
      )
        return yield* driverError(
          "unavailable",
          "The owned Gateway exited during process discovery.",
        )
      const selected: Array<{ pid: number; parentPid: number }> = []
      const parents = [gateway.pid]
      const seen = new Set(parents)
      for (const process of [...earlier, ...owned.values()])
        if (
          !seen.has(process.pid) &&
          rows.some(
            (row) => row.pid === process.pid && row.parentPid !== gateway.pid,
          ) &&
          (yield* observeLocalProcessBirth(process.pid).pipe(
            Effect.orElseSucceed(() => null),
          )) === process.birthIdentity
        ) {
          seen.add(process.pid)
          selected.push(rows.find((row) => row.pid === process.pid) ?? process)
          parents.push(process.pid)
        }
      let truncated = false
      while (parents.length > 0) {
        const parent = parents.pop()
        for (const row of rows) {
          if (row.parentPid !== parent || seen.has(row.pid)) continue
          seen.add(row.pid)
          if (selected.length >= 127) {
            truncated = true
            continue
          }
          selected.push(row)
          parents.push(row.pid)
        }
      }
      const current = new Map<number, OwnedProcess>()
      for (const row of selected) {
        const birthIdentity = yield* observeLocalProcessBirth(row.pid).pipe(
          Effect.catch(() => Effect.succeed(null)),
        )
        if (birthIdentity === null) continue
        const previous = owned.get(row.pid)
        const processId =
          previous?.birthIdentity === birthIdentity
            ? previous.processId
            : `process_${yield* crypto.randomUUIDv4}`
        current.set(row.pid, { ...row, birthIdentity, processId })
      }
      owned = current
      return {
        observedAt: yield* Clock.currentTimeMillis,
        truncated,
        processes: [...owned.values()].map((value) => ({
          ...value,
          role: "gateway_descendant",
          state: "observed_live",
        })),
      }
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError(() =>
        driverError(
          "unavailable",
          "Live descendant ownership could not be established on this host.",
        ),
      ),
    )
    const listWithin = (failed: ProcessReadFailed) =>
      Effect.gen(function* () {
        const deadline =
          (yield* Clock.currentTimeMillis) +
          Duration.toMillis(PROCESS_READ_BOUND)
        let failing = false
        for (;;) {
          const read = yield* Effect.result(list)
          if (Result.isSuccess(read)) return read.success
          const failure = read.failure
          if (
            failure.code !== "unavailable" ||
            (yield* Clock.currentTimeMillis) >= deadline
          )
            return yield* failure
          if (!failing)
            yield* failed({ code: failure.code, message: failure.message })
          failing = true
          yield* Effect.sleep(PROCESS_READ_PAUSE)
        }
      })
    const interrupt = (
      input: {
        readonly processId: string
        readonly signal: "SIGTERM" | "SIGINT" | "SIGKILL"
      },
      failed: ProcessReadFailed,
    ) =>
      Effect.gen(function* () {
        yield* listWithin(failed)
        const selected = [...owned.values()].find(
          (value) => value.processId === input.processId,
        )
        if (
          selected === undefined ||
          (yield* observeLocalProcessBirth(selected.pid)) !==
            selected.birthIdentity
        )
          return yield* driverError(
            "unavailable",
            "The selected process is no longer an owned live descendant.",
          )
        yield* Effect.try({
          try: () => process.kill(selected.pid, input.signal),
          catch: () =>
            driverError(
              "operation_failed",
              "The verified process could not be signalled.",
            ),
        })
        return {
          delivered: true,
          processId: selected.processId,
          birthIdentity: selected.birthIdentity,
          signal: input.signal,
        }
      })
    const gone = (value: OwnedProcess) =>
      observeLocalProcessBirth(value.pid).pipe(
        Effect.map((birth) => birth !== value.birthIdentity),
        Effect.catch(() => Effect.succeed(true)),
      )
    const interruptChildren = (
      input: {
        readonly parentPid: number
        readonly signal: "SIGTERM" | "SIGINT" | "SIGKILL"
      },
      failed: ProcessReadFailed,
    ) =>
      Effect.gen(function* () {
        yield* listWithin(failed)
        const children = [...owned.values()].filter(
          (value) => value.parentPid === input.parentPid,
        )
        const signalled: Array<OwnedProcess> = []
        for (const value of children) {
          if (yield* gone(value)) continue
          const sent = yield* Effect.try({
            try: () => {
              process.kill(value.pid, input.signal)
              return true
            },
            catch: (cause) => cause,
          }).pipe(
            Effect.catch((cause) =>
              Predicate.hasProperty(cause, "code") && cause.code === "ESRCH"
                ? Effect.succeed(false)
                : Effect.fail(
                    driverError(
                      "operation_failed",
                      "The verified process could not be signalled.",
                    ),
                  ),
            ),
          )
          if (sent) signalled.push(value)
        }
        return {
          delivered: signalled.length > 0,
          signal: input.signal,
          processes: signalled.map((value) => ({
            processId: value.processId,
            pid: value.pid,
            birthIdentity: value.birthIdentity,
          })),
        }
      })
    let frozen: ReadonlyArray<{
      readonly pid: number
      readonly birthIdentity: string
    }> = []
    const signal = (pid: number, name: "SIGSTOP" | "SIGCONT") =>
      Effect.try({
        try: () => process.kill(pid, name),
        catch: () =>
          driverError(
            "operation_failed",
            "The verified process could not be signalled.",
          ),
      })
    const stopUnlessExited = (pid: number) =>
      Effect.try({
        try: () => {
          process.kill(pid, "SIGSTOP")
          return true
        },
        catch: (cause) => cause,
      }).pipe(
        Effect.catch((cause) =>
          Predicate.hasProperty(cause, "code") && cause.code === "ESRCH"
            ? Effect.succeed(false)
            : Effect.fail(
                driverError(
                  "operation_failed",
                  "The verified process could not be signalled.",
                ),
              ),
        ),
      )
    const freezeDescendants = (failed: ProcessReadFailed) =>
      Effect.gen(function* () {
        const listed = yield* listWithin(failed)
        const fresh = listed.processes.filter(
          (value) => !frozen.some((held) => held.pid === value.pid),
        )
        let stopped = 0
        for (const value of fresh) {
          if (!(yield* stopUnlessExited(value.pid))) continue
          frozen = [
            ...frozen,
            { pid: value.pid, birthIdentity: value.birthIdentity },
          ]
          stopped += 1
        }
        return stopped
      })
    const freeze = (failed: ProcessReadFailed, descendants: boolean) =>
      Effect.gen(function* () {
        if (frozen.length > 0) return { frozen: true, processes: frozen.length }
        if (
          gateway.exitCode !== null ||
          gateway.signalCode !== null ||
          gateway.pid === undefined
        )
          return yield* driverError(
            "unavailable",
            "The owned Gateway is not running, so there is nothing to freeze.",
          )
        const birthIdentity = yield* observeLocalProcessBirth(gateway.pid).pipe(
          Effect.catch(() => Effect.succeed(null)),
        )
        if (birthIdentity === null)
          return yield* driverError(
            "unavailable",
            "The owned Gateway's process could not be verified.",
          )
        yield* signal(gateway.pid, "SIGSTOP")
        frozen = [{ pid: gateway.pid, birthIdentity }]
        if (!descendants) return { frozen: true, processes: frozen.length }
        let fresh = yield* freezeDescendants(failed)
        while (fresh > 0) fresh = yield* freezeDescendants(failed)
        return { frozen: true, processes: frozen.length }
      })
    const freezeOne = (failed: ProcessReadFailed, processId: string) =>
      Effect.gen(function* () {
        if (frozen.length > 0) return { frozen: true, processes: frozen.length }
        yield* listWithin(failed)
        const selected = [...owned.values()].find(
          (value) => value.processId === processId,
        )
        if (
          selected === undefined ||
          (yield* observeLocalProcessBirth(selected.pid).pipe(
            Effect.orElseSucceed(() => null),
          )) !== selected.birthIdentity
        )
          return yield* driverError(
            "unavailable",
            "The selected process is no longer an owned live descendant.",
          )
        yield* signal(selected.pid, "SIGSTOP")
        frozen = [{ pid: selected.pid, birthIdentity: selected.birthIdentity }]
        return { frozen: true, processes: frozen.length }
      })
    const thaw = Effect.gen(function* () {
      const held = [...frozen].reverse()
      frozen = []
      let thawed = 0
      for (const value of held) {
        const birth = yield* observeLocalProcessBirth(value.pid).pipe(
          Effect.catch(() => Effect.succeed(null)),
        )
        if (birth !== value.birthIdentity) continue
        yield* signal(value.pid, "SIGCONT").pipe(Effect.ignore)
        thawed += 1
      }
      return { frozen: false, processes: thawed }
    })
    return {
      carried: Effect.sync(() => [...earlier, ...owned.values()]),
      list: serial.withPermits(1)(list),
      listWithin: (failed: ProcessReadFailed) =>
        serial.withPermits(1)(listWithin(failed)),
      frozen: Effect.sync(() =>
        frozen.some((held) => held.pid === gateway.pid),
      ),
      freeze: (failed: ProcessReadFailed, descendants: boolean) =>
        serial
          .withPermits(1)(freeze(failed, descendants))
          .pipe(Effect.tapError(() => serial.withPermits(1)(thaw))),
      freezeOne: (failed: ProcessReadFailed, processId: string) =>
        serial
          .withPermits(1)(freezeOne(failed, processId))
          .pipe(Effect.tapError(() => serial.withPermits(1)(thaw))),
      thaw: serial.withPermits(1)(thaw),
      interrupt: (
        input: Parameters<typeof interrupt>[0],
        failed: ProcessReadFailed,
      ) =>
        serial
          .withPermits(1)(interrupt(input, failed))
          .pipe(
            Effect.mapError((error) =>
              error instanceof DriverError
                ? error
                : driverError("unavailable", error.message),
            ),
          ),
      interruptChildren: (
        input: Parameters<typeof interruptChildren>[0],
        failed: ProcessReadFailed,
      ) => serial.withPermits(1)(interruptChildren(input, failed)),
    }
  })
}
