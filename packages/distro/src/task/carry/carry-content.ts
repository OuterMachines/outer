import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import * as Crypto from "@outer/utils/crypto"
import {
  Clock,
  type Context,
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
} from "effect"
import type { LeadContent } from "#outer/lead/lead-content"
import { carryAddressOf } from "#outer/task/carry/carry-seal"
import { LeadContentChannels } from "#outer/lead/lead-content-channels"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"

export class CarryContentError extends Data.TaggedError("CarryContentError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class CarryContentGone extends Data.TaggedError("CarryContentGone")<{
  readonly message: string
}> {}

export class CarryOutOfTime extends Data.TaggedError("CarryOutOfTime")<{
  readonly message: string
}> {}

const unsent = (message: string) => (cause: unknown) =>
  new CarryContentError({ message, cause })

const outOfTime = () =>
  new CarryOutOfTime({
    message:
      "The time the carry had ran out before this piece reached the lead.",
  })

export const inTime = (until: number) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      now >= until ? Effect.fail(outOfTime()) : Effect.void,
    ),
  )

const within = <A, E, R>(until: number, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (now >= until) return yield* outOfTime()
    const done = yield* Effect.timeoutOption(
      effect,
      Duration.millis(until - now),
    )
    if (Option.isNone(done)) return yield* outOfTime()
    return done.value
  })

const TOO_MANY_WAIT = Duration.millis(200)

const unlessTooMany = <A extends { readonly outcome: string }, E, R>(
  until: number,
  attempt: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    while (true) {
      const answer = yield* within(until, attempt)
      if (
        answer.outcome !== "refused" ||
        !("reason" in answer) ||
        answer.reason !== "too_many"
      )
        return answer
      yield* Effect.sleep(TOO_MANY_WAIT)
    }
  })

export const storeHostedCarryBytes = (input: {
  readonly owner: LeadOwner
  readonly address: string
  readonly bytes: Uint8Array
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const roots = yield* resolveOuterRuntimeRoots
    const target = path.join(
      roots.root,
      "carry",
      "hosted",
      leadOwnerId(input.owner),
      input.address.slice("sha256:".length),
    )
    if (yield* fileSystem.exists(target)) return input.bytes.byteLength
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true })
    const staged = `${target}.${yield* (yield* Crypto.Crypto).randomUUIDv4}.tmp`
    yield* fileSystem
      .writeFile(staged, input.bytes)
      .pipe(
        Effect.andThen(fileSystem.rename(staged, target)),
        Effect.ensuring(
          fileSystem.remove(staged, { force: true }).pipe(Effect.ignore),
        ),
      )
    return input.bytes.byteLength
  }).pipe(
    Effect.mapError(
      unsent("A piece of a Task's carry could not be stored on this computer."),
    ),
  )

export const putCarryBytes = (input: {
  readonly owner: LeadOwner
  readonly taskId: string
  readonly address: string
  readonly bytes: Uint8Array
  readonly until: number
}) =>
  Effect.gen(function* () {
    const content = yield* LeadContentChannels
    const answer = yield* unlessTooMany(
      input.until,
      content
        .put(input.owner, {
          address: input.address,
          size: input.bytes.byteLength,
          read: (offset, length) =>
            Effect.succeed(input.bytes.subarray(offset, offset + length)),
          for: { kind: "carry", task: input.taskId },
        })
        .pipe(
          Effect.mapError(
            unsent("A piece of a Task's carry could not be put at the lead."),
          ),
        ),
    )
    if (answer.outcome === "held" && answer.complete) return answer.sent
    return yield* new CarryContentError({
      message:
        answer.outcome === "held"
          ? "The lead did not take all of a piece of a Task's carry."
          : `The lead refused a piece of a Task's carry: ${answer.reason}.`,
    })
  })

const readLocalUpload = (
  content: Context.Service.Shape<typeof LeadContent>,
  owner: LeadOwner,
  address: string,
  size: number,
) =>
  Effect.gen(function* () {
    const id = leadOwnerId(owner)
    let bytes: Uint8Array | undefined
    let offset = 0
    while (offset < size) {
      const part = yield* content.getUpload(id, { address, offset })
      if (
        part.outcome !== "content" ||
        part.size !== size ||
        part.offset !== offset ||
        part.bytes.length === 0 ||
        part.bytes.length > size - offset
      )
        return Option.none<Uint8Array>()
      bytes ??= new Uint8Array(size)
      bytes.set(part.bytes, offset)
      offset += part.bytes.length
    }
    return bytes !== undefined && carryAddressOf(bytes) === address
      ? Option.some(bytes)
      : Option.none<Uint8Array>()
  }).pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()))

export const getCarryBytes = (input: {
  readonly owner: LeadOwner
  readonly address: string
  readonly until: number
  readonly size: number
  readonly sources?: ReadonlyArray<string>
  readonly localUploads?: Context.Service.Shape<typeof LeadContent> | undefined
}) =>
  Effect.gen(function* () {
    if (input.localUploads !== undefined) {
      const held = yield* within(
        input.until,
        readLocalUpload(
          input.localUploads,
          input.owner,
          input.address,
          input.size,
        ),
      )
      if (Option.isSome(held)) return held.value
    }
    const content = yield* LeadContentChannels
    const pieces: Array<Uint8Array> = []
    let size = 0
    const answer = yield* unlessTooMany(
      input.until,
      content
        .get(input.owner, {
          address: input.address,
          offset: 0,
          ...(input.sources === undefined ? {} : { sources: input.sources }),
          sized: (declared) =>
            declared === input.size
              ? Effect.void
              : Effect.fail(
                  new CarryContentError({
                    message:
                      "The computer gave a different size for this piece of the Task's carry.",
                  }),
                ),
          write: (bytes) =>
            Effect.sync(() => {
              pieces.push(bytes.slice())
              size += bytes.byteLength
            }),
        })
        .pipe(
          Effect.mapError(
            unsent(
              input.sources === undefined
                ? "A piece of a Task's carry could not be read from the lead."
                : "A piece of a Task's carry could not be read from the computer that left it.",
            ),
          ),
        ),
    )
    if (answer.outcome === "refused")
      return yield* answer.reason === "missing" && input.sources === undefined
        ? new CarryContentGone({
            message: "The lead no longer holds what was carried for this Task.",
          })
        : new CarryContentError({
            message:
              input.sources === undefined
                ? `The lead does not give a piece of the Task's carry: ${answer.reason}.`
                : `No reachable computer gave a piece of the Task's carry: ${answer.reason}.`,
          })
    const whole = new Uint8Array(size)
    let at = 0
    for (const piece of pieces) {
      whole.set(piece, at)
      at += piece.byteLength
    }
    return whole
  })
