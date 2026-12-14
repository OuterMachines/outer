import { createHash } from "node:crypto"
import { EXEC_SERVER_GUEST_EXECUTABLES } from "#exec-server/guest-names"
import {
  placeError,
  type PlaceProcessOwner,
  type PlaceResource,
} from "@outer/services/place"
import { Effect, type FileSystem, Schema, Stream } from "effect"

const chunkBytes = 64 * 1024
const jobEvidence = Schema.fromJsonString(
  Schema.Struct({
    challenge: Schema.String,
    execServer: Schema.String,
    bytes: Schema.Int,
    bootId: Schema.String.check(
      Schema.isPattern(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u),
    ),
    cpuCount: Schema.Int,
    memoryBytes: Schema.Int,
  }),
)

const refused = () =>
  placeError({
    code: "validation_failed",
    message:
      "The isolated guest could not confirm the job's environment or private files.",
  })

export const openExecJob = (input: {
  readonly start: NonNullable<PlaceResource["startProcess"]>
  readonly fileSystem: FileSystem.FileSystem
  readonly owner: PlaceProcessOwner
  readonly challenge: string
}) =>
  Effect.gen(function* () {
    const start = (args: ReadonlyArray<string>) =>
      input.start({
        argv: [EXEC_SERVER_GUEST_EXECUTABLES.linux, "job", ...args],
        cwd: "/",
        environment: {},
        ...(args[0] === "run" ? { owner: input.owner } : {}),
      })
    const call = <E = never>(
      args: ReadonlyArray<string>,
      transfer?:
        | {
            readonly kind: "put"
            readonly source: Stream.Stream<Uint8Array, E>
            readonly bytes: bigint
          }
        | {
            readonly kind: "get"
            readonly file: string
            readonly limit: bigint
          },
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = input.fileSystem
          const process = yield* start(args)
          const hash = createHash("sha256")
          let size = 0n
          if (transfer?.kind === "put") {
            yield* Stream.runForEach(transfer.source, (bytes) =>
              Effect.gen(function* () {
                size += BigInt(bytes.byteLength)
                if (size > transfer.bytes) yield* refused()
                hash.update(bytes)
                for (
                  let offset = 0;
                  offset < bytes.byteLength;
                  offset += chunkBytes
                )
                  yield* process.write(
                    bytes.subarray(offset, offset + chunkBytes),
                  )
              }),
            )
            if (size !== transfer.bytes) return yield* refused()
          }
          yield* process.closeInput
          const dest =
            transfer?.kind === "get"
              ? yield* fs.open(transfer.file, { flag: "wx", mode: 0o400 })
              : undefined
          let stdout = ""
          let stderr = ""
          const decode = new TextDecoder()
          for (;;) {
            const frame = yield* process.output
            if (frame.kind === "exit") {
              if (frame.jobs || frame.exitSignal || frame.exitCode === null)
                return yield* refused()
              if (args[0] === "lookup" && frame.exitCode === 127)
                return { stdout, size, status: "absent" as const }
              if (
                frame.exitCode !== 0 ||
                stderr !== (transfer ? hash.digest("hex") : "")
              )
                return yield* refused()
              return { stdout, size, status: "present" as const }
            }
            if (frame.kind === "stdout" && transfer?.kind === "get" && dest) {
              size += BigInt(frame.payload.byteLength)
              if (size > transfer.limit) return yield* refused()
              hash.update(frame.payload)
              yield* dest.writeAll(frame.payload)
            } else {
              if (
                stdout.length + stderr.length + frame.payload.byteLength >
                2048
              )
                return yield* refused()
              if (frame.kind === "stdout")
                stdout += decode.decode(frame.payload)
              else stderr += decode.decode(frame.payload)
            }
          }
        }),
      ).pipe(Effect.mapError(refused))
    const opened = yield* call(["open", input.challenge])
    const evidence = yield* Schema.decodeUnknownEffect(jobEvidence, {
      onExcessProperty: "error",
    })(opened.stdout).pipe(Effect.mapError(refused))
    if (evidence.challenge !== input.challenge) return yield* refused()
    return {
      evidence,
      delivery: {
        put: <E>(
          key: string,
          source: Stream.Stream<Uint8Array, E>,
          bytes: bigint,
        ) =>
          call(["put", key, bytes.toString()], {
            kind: "put",
            source,
            bytes,
          }).pipe(Effect.asVoid),
        output: (key: string) => call(["output", key, "0"]).pipe(Effect.asVoid),
        get: (key: string, file: string, limit: bigint) =>
          call(["get", key, limit.toString()], {
            kind: "get",
            file,
            limit,
          }).pipe(Effect.map((reply) => reply.size)),
      },
      lookup: (name: string) =>
        call(["lookup", name]).pipe(
          Effect.map((reply) => reply.status),
          Effect.orElseSucceed(() => "unknown" as const),
        ),
      run: (argv: ReadonlyArray<string>) =>
        start(["run", ...argv]).pipe(
          Effect.map((process) => ({
            ...process,
            output: process.output.pipe(
              Effect.flatMap((frame): typeof process.output => {
                if (
                  frame.kind !== "exit" ||
                  frame.exitCode !== 125 ||
                  frame.exitSignal
                )
                  return Effect.succeed(frame)
                return call(["outcome"]).pipe(
                  Effect.map(({ stdout }) => {
                    if (stdout === "exit") return frame
                    if (stdout === "jobs")
                      return { kind: "exit", exitCode: 0, jobs: true } as const
                    if (/^SIG[A-Z0-9]{1,24}$/u.test(stdout))
                      return {
                        kind: "exit",
                        exitCode: null,
                        exitSignal: stdout,
                      } as const
                    return { kind: "exit", exitCode: null } as const
                  }),
                )
              }),
            ),
          })),
        ),
    }
  })
