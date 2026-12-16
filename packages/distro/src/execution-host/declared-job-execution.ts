import { jobDirectory } from "#outer/execution-host/declared-job-directory"
import { workerTool } from "#outer/execution-host/declared-tool-catalog"
import { executeJobTool } from "#outer/execution-host/declared-tool-execution"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts/execution-surface-placement"
import type {
  DeclaredJobReceipt,
  StagedFolderFile,
} from "@outer/gate/contracts/space-resources"
import {
  JOB_STREAM_BYTES,
  type JobResult,
} from "@outer/gate/contracts/space-resources/job-peer"
import { byteCount, CHUNK_BYTES } from "@outermachines/volume"
import { foldedFolderPath } from "@outer/services/sandbox"
import { Clock, Effect, FileSystem, Option, Path, Stream } from "effect"
import {
  jobFailure,
  recordJobReceipt,
  type RecordedJob,
} from "#outer/execution-host/declared-job-store"
import { taskJobFiles } from "#outer/folders/job-files"
import {
  fileFailure,
  type JobFilesInput,
} from "#outer/folders/job-file-identity"
import type { JobLifetime } from "#outer/place/disposable-job"
import { TaskPlacePreparation } from "#outer/place/preparation"
import { verifyJobWorkerAuthority } from "#outer/spaces/job-receipt-authority"

const privateFilesFailure = () =>
  jobFailure(
    "invalid_request",
    "A declared job file is missing, duplicated, linked, changed or outside its private workspace.",
  )
const storageFailure = () =>
  jobFailure(
    "unavailable",
    "The declared files exceed the worker’s reserved storage. Use a Place with more free storage.",
  )

function exactLength<E, R>(
  source: Stream.Stream<Uint8Array, E, R>,
  size: bigint,
) {
  return Stream.suspend(() => {
    let left = size
    const checked = source.pipe(
      Stream.tap((chunk) => {
        left -= BigInt(chunk.byteLength)
        return left < 0n ? Effect.fail(privateFilesFailure()) : Effect.void
      }),
    )
    return Stream.concat(
      checked,
      Stream.fromEffectDrain(
        Effect.suspend(() =>
          left === 0n ? Effect.void : Effect.fail(privateFilesFailure()),
        ),
      ),
    )
  })
}

const commandFailed = () =>
  jobFailure(
    "interrupted",
    "The worker could not run the command in its private workspace.",
  )
const unavailableCommand = () =>
  jobFailure(
    "unavailable",
    "The selected Place could not confirm the executable in this job’s private workspace. The command did not start.",
  )
const unsupported = () =>
  jobFailure(
    "unsupported",
    "The worker cannot verify this workload or its command environment.",
  )

const omission = "\n[... output omitted ...]\n"
const tailOffset = Math.floor(JOB_STREAM_BYTES / 2)
const retainedBytes = JOB_STREAM_BYTES - Buffer.byteLength(omission)
const headBytes = Math.floor(retainedBytes / 2)
const tailBytes = retainedBytes - headBytes

function commandStream() {
  const bytes = new Uint8Array(JOB_STREAM_BYTES)
  let cursor = 0
  let wrapped = false
  return {
    append(chunk: Uint8Array) {
      const space = bytes.length - cursor
      if (chunk.length <= space) {
        bytes.set(chunk, cursor)
        cursor += chunk.length
        return
      }
      wrapped = true
      bytes.set(chunk.subarray(0, space), cursor)
      const tail = chunk.subarray(
        -Math.min(chunk.length - space, bytes.length - tailOffset),
      )
      bytes.set(tail, tailOffset)
      cursor = tailOffset + tail.length
    },
    finish() {
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
      const text = wrapped
        ? decoder.decode(bytes.subarray(0, tailOffset), { stream: true }) +
          decoder.decode(bytes.subarray(cursor), { stream: true }) +
          decoder.decode(bytes.subarray(tailOffset, cursor))
        : decoder.decode(bytes.subarray(0, cursor))
      let remaining = Buffer.byteLength(text)
      if (!wrapped && remaining <= bytes.length)
        return { text, truncated: false }
      const { read } = new TextEncoder().encodeInto(
        text,
        bytes.subarray(0, headBytes),
      )
      let start = 0
      for (const character of text) {
        if (remaining <= tailBytes) break
        remaining -= Buffer.byteLength(character)
        start += character.length
      }
      return {
        text: text.slice(0, read) + omission + text.slice(start),
        truncated: true,
      }
    },
  }
}

export function advanceWorker(
  record: RecordedJob,
  outcome: DeclaredJobReceipt["outcome"],
  physical?: NonNullable<RecordedJob["physical"]>,
  commandResult?: JobResult,
) {
  return Effect.gen(function* () {
    const receipt = record.receipt
    if (!receipt || record.side !== "worker")
      return yield* Effect.fail(commandFailed())
    return yield* recordJobReceipt(
      record,
      {
        ...receipt,
        revision: receipt.revision + 1,
        observedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        outcome,
      },
      physical,
      commandResult,
    )
  })
}

export type JobPrivateOutput = {
  readonly lifetime: JobLifetime
  readonly stages: Map<string, StagedFolderFile>
  binding?: JobFilesInput
  commandResult?: JobResult
}

export function executeDeclaredJob(
  initial: RecordedJob,
  reservation: ExecutionSurfaceReservationReceipt,
  pending: JobPrivateOutput,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const preparation = yield* TaskPlacePreparation
    const { request, access } = initial
    const { job, executor, principal } = request
    if (principal.kind !== "context_identity")
      return yield* Effect.fail(unsupported())
    const actor = personRef(principal.contextIdentityId)
    const fromComputer = executor.computerId
    const authority = verifyJobWorkerAuthority({ actor, request, fromComputer })
    yield* authority
    const tool =
      job.workload.kind === "tool"
        ? yield* workerTool(request, access.aliases)
        : undefined
    const checkTool = tool
      ? workerTool(request, access.aliases).pipe(
          Effect.flatMap((current) =>
            current.entry === tool.entry
              ? Effect.void
              : Effect.fail(unsupported()),
          ),
        )
      : Effect.void
    const check = authority.pipe(Effect.andThen(checkTool))
    const names = [...Object.keys(job.inputs), ...Object.keys(job.outputs)]
    if (
      new Set(names.map((name) => foldedFolderPath(name))).size !== names.length
    )
      return yield* Effect.fail(privateFilesFailure())
    const directory = yield* jobDirectory(reservation.reservationId)
    const cwd = path.join(directory, "work")
    const argv = job.workload.kind === "command" ? job.workload.argv : undefined
    const capacity = byteCount(reservation.resources.storageBytes)
    const inputs = Object.entries(job.inputs)
    let bytes = inputs.reduce((n, [, pin]) => n + byteCount(pin.bytes), 0n)
    if (bytes > capacity) return yield* Effect.fail(storageFailure())
    const work = yield* Effect.scoped(
      Effect.gen(function* () {
        const place = yield* preparation
          .openJob({
            request,
            reservation,
            directory,
            ...(tool && { toolEntry: tool.entry }),
            lifetime: pending.lifetime,
          })
          .pipe(
            Effect.mapError((error) =>
              error.code === "resource_exhausted"
                ? jobFailure(
                    "unavailable",
                    "The selected Place has no free capacity for this job. Try again after other work finishes.",
                  )
                : unsupported(),
            ),
          )
        const delivery = place.delivery
        const checkCommand = !argv
          ? Effect.void
          : place.lookup(argv[0]).pipe(
              Effect.mapError(unavailableCommand),
              Effect.flatMap((status) =>
                status === "present"
                  ? Effect.void
                  : Effect.fail(unavailableCommand()),
              ),
            )
        yield* checkCommand
        yield* check
        const binding = {
          actor,
          request,
          ...access,
          fromComputer,
          receipt: place.receipt,
        }
        pending.binding = binding
        const files = yield* taskJobFiles(binding)
        const running = yield* advanceWorker(
          initial,
          { state: "running", independent: false },
          place.receipt,
        )
        for (const name of names) {
          const directory = path.dirname(path.join(cwd, name))
          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
        }
        for (const [key, pin] of inputs) {
          if (tool) yield* check
          const size = byteCount(pin.bytes)
          const chunks = exactLength(files.inputChunks(key), size)
          if (delivery) {
            yield* delivery.put(key, chunks, size)
            continue
          }
          const target = path.join(cwd, key)
          yield* Stream.run(
            chunks,
            fs.sink(target, { flag: "wx", mode: 0o400 }),
          )
          const saved = yield* fs.lstat(target)
          if (
            saved.type !== "File" ||
            Option.getOrNull(saved.nlink) !== 1n ||
            saved.size !== size
          )
            return yield* Effect.fail(privateFilesFailure())
        }
        yield* check
        for (const key of Object.keys(job.outputs)) {
          yield* files.admitPrivateStage(key)
          if (delivery)
            yield* delivery
              .output(key)
              .pipe(Effect.mapError(privateFilesFailure))
        }
        yield* checkCommand
        yield* check
        const independent = yield* advanceWorker(running, {
          state: "running",
          independent: true,
        })
        if (tool) {
          if (!("runTool" in place) || !place.runTool)
            return yield* Effect.fail(unsupported())
          const process = yield* place.runTool.pipe(
            Effect.mapError(() =>
              jobFailure(
                "interrupted",
                "The worker could not confirm tool startup in the private workspace. Check its receipt before retrying.",
              ),
            ),
          )
          const toolResult = yield* executeJobTool(
            process,
            tool,
            job.operationId,
          )
          pending.commandResult = { toolResult }
          if (toolResult.isError)
            return yield* Effect.fail(
              jobFailure(
                "invalid_request",
                "The selected tool reported an error.",
              ),
            )
          return { independent, files }
        }
        if (!argv) return yield* Effect.fail(unsupported())
        const process = yield* place
          .run(argv)
          .pipe(Effect.mapError(commandFailed))
        yield* process.closeInput.pipe(Effect.mapError(commandFailed))
        const streams = { stdout: commandStream(), stderr: commandStream() }
        for (;;) {
          const frame = yield* process.output.pipe(
            Effect.mapError(commandFailed),
          )
          if (frame.kind !== "exit") {
            streams[frame.kind].append(frame.payload)
            continue
          }
          const stdout = streams.stdout.finish()
          const stderr = streams.stderr.finish()
          pending.commandResult = {
            exitCode: frame.exitCode,
            stdout: stdout.text,
            stderr: stderr.text,
            stdoutTruncated: stdout.truncated,
            stderrTruncated: stderr.truncated,
          }
          if (
            frame.exitCode === null ||
            frame.exitCode < 0 ||
            frame.exitSignal
          ) {
            const signal =
              frame.exitSignal && /^SIG[A-Z0-9]{1,24}$/u.test(frame.exitSignal)
                ? ` by ${frame.exitSignal}`
                : ""
            return yield* Effect.fail(
              jobFailure(
                "interrupted",
                `The worker command was interrupted${signal}. Check the receipt and output before starting a new job.`,
              ),
            )
          }
          if (frame.exitCode !== 0)
            return yield* Effect.fail(
              jobFailure(
                "invalid_request",
                `The worker command ended with exit code ${String(frame.exitCode)}.`,
              ),
            )
          if (frame.jobs)
            return yield* Effect.fail(
              jobFailure(
                "interrupted",
                "The command exited while child processes were still running. Wait for them to finish before exiting.",
              ),
            )
          break
        }
        if (delivery) {
          let remaining = capacity - bytes
          for (const key of Object.keys(job.outputs)) {
            const target = path.join(cwd, key)
            remaining -= yield* delivery
              .get(key, target, remaining)
              .pipe(Effect.mapError(privateFilesFailure))
          }
        }
        return { independent, files }
      }),
    ).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const { lifetime } = pending
          if (lifetime.retire && (yield* lifetime.retire))
            delete lifetime.retire
        }),
      ),
    )
    if (pending.lifetime.retire)
      return yield* Effect.fail(
        jobFailure(
          "needs_review",
          "The worker could not confirm that the private Place stopped.",
        ),
      )
    for (const key of Object.keys(job.outputs)) {
      yield* checkTool
      const target = path.join(cwd, key)
      if ((yield* fs.realPath(target)) !== target)
        return yield* Effect.fail(privateFilesFailure())
      const info = yield* fs.lstat(target)
      bytes += info.size
      if (info.type !== "File" || Option.getOrNull(info.nlink) !== 1n)
        return yield* Effect.fail(privateFilesFailure())
      if (bytes > capacity) return yield* Effect.fail(storageFailure())
      const staged = yield* work.files.stageChunks(
        key,
        exactLength(
          fs
            .stream(target, { chunkSize: CHUNK_BYTES })
            .pipe(Stream.mapError(privateFilesFailure)),
          info.size,
        ),
      )
      pending.stages.set(key, staged)
      const after = yield* fs.lstat(target)
      if (
        byteCount(staged.bytes) !== info.size ||
        after.size !== info.size ||
        after.type !== "File" ||
        Option.getOrNull(after.nlink) !== 1n ||
        after.dev !== info.dev ||
        Option.getOrNull(after.ino) !== Option.getOrNull(info.ino) ||
        Option.getOrNull(after.mtime)?.getTime() !==
          Option.getOrNull(info.mtime)?.getTime() ||
        (yield* fs.realPath(target)) !== target
      )
        return yield* Effect.fail(privateFilesFailure())
    }
    return yield* advanceWorker(
      work.independent,
      {
        state: "completed",
        outputs: Object.fromEntries(pending.stages),
      },
      undefined,
      pending.commandResult,
    )
  }).pipe(Effect.scoped, Effect.mapError(fileFailure))
}
