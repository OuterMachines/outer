import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Context, Effect, Layer } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  makeSeatedObjectAuthority,
  type SeatedObjectAuthorityError,
  type SeatedObjectDecision,
} from "#outer/fleet/seated-object-authority"
import {
  type CurrentTaskFleetSeatDecision,
  type CurrentTaskFleetSeatResolverError,
  resolveCurrentTaskFleetSeatDecision,
} from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { pairedComputersHeard } from "#outer/fleet/paired-computers-heard"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import * as Crypto from "@outer/utils/crypto"

export type FolderHeadSeatInput = {
  readonly folderId: string
  readonly spaceId: string
  readonly ownerPrincipal: OwnerPrincipalRef
}

type SeatOperation = (
  input: FolderHeadSeatInput,
) => Effect.Effect<
  SeatedObjectDecision,
  SeatedObjectAuthorityError,
  Crypto.Crypto
>

export class FolderHeadSeat extends Context.Service<
  FolderHeadSeat,
  {
    readonly ensure: SeatOperation
    readonly take: (
      input: FolderHeadSeatInput,
      renewal?: { readonly renewWithinMs: number },
    ) => Effect.Effect<
      SeatedObjectDecision,
      SeatedObjectAuthorityError,
      Crypto.Crypto
    >
    readonly takeOver: SeatOperation
    readonly handOff: (
      input: FolderHeadSeatInput & { readonly target: string },
    ) => Effect.Effect<
      SeatedObjectDecision,
      SeatedObjectAuthorityError,
      Crypto.Crypto
    >
    readonly current: (
      input: FolderHeadSeatInput,
    ) => Effect.Effect<
      CurrentTaskFleetSeatDecision,
      CurrentTaskFleetSeatResolverError
    >
    readonly holder: (
      input: FolderHeadSeatInput,
    ) => Effect.Effect<string | null>
    readonly unrecordedFork: (
      input: FolderHeadSeatInput,
    ) => Effect.Effect<boolean, SeatedObjectAuthorityError, Crypto.Crypto>
  }
>()("@outer/distro/FolderHeadSeat") {}

const FOLDER_HEAD_UNATTENDED_RENEWAL_MS = 600_000

function folderHeadHolder(
  facts: Parameters<typeof resolveCurrentTaskFleetSeatDecision>[0],
  input: { readonly folderId: string; readonly spaceId: string },
) {
  return Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      resolveCurrentTaskFleetSeatDecision(facts, {
        taskId: input.folderId,
        objectFamily: "folder",
        scope: journalSpaceScope(input.spaceId),
        at: new Date(now).toISOString(),
        inspectLifecycle: true,
      }),
    ),
    Effect.map(({ seat }): string | null => seat.holderComputer.computerId),
    Effect.orElseSucceed(() => null),
  )
}

const keptSeatSpaces = tableReadFamily<
  | {
      readonly spaceId: string
      readonly ownerKind: string
      readonly ownerId: string
    }
  | undefined
>(256)

export const folderHeadSeatLayer = Layer.effect(
  FolderHeadSeat,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const pairings = yield* OuterComputerPairingRepository
    const seats = yield* makeSeatedObjectAuthority({
      family: "folder",
      label: "Folder head",
      genesisKey: "folderId",
      maximumUnattendedRenewalMs: FOLDER_HEAD_UNATTENDED_RENEWAL_MS,
      pairedComputersHeard: pairedComputersHeard(pairings, database),
      resolveSpace: (request) =>
        request.spaceId === null
          ? Effect.succeed(undefined)
          : keptSeatSpaces(database)
              .read(
                request.spaceId,
                "",
                database.db
                  .select({
                    spaceId: outerUserSpaces.id,
                    ownerKind: outerUserSpaces.ownerPrincipalKind,
                    ownerId: outerUserSpaces.ownerPrincipalId,
                  })
                  .from(outerUserSpaces)
                  .where(eq(outerUserSpaces.id, request.spaceId))
                  .get(),
              )
              .pipe(
                Effect.map((space) =>
                  space !== undefined &&
                  ownerPrincipalRefsEqual(
                    space.ownerKind === "collective"
                      ? {
                          kind: "collective",
                          collectiveContextId: space.ownerId,
                        }
                      : {
                          kind: "context_identity",
                          contextIdentityId: space.ownerId,
                        },
                    request.ownerPrincipal,
                  )
                    ? { spaceId: space.spaceId }
                    : undefined,
                ),
              ),
      resolveSeat: (input) =>
        resolveCurrentTaskFleetSeatDecision(facts, {
          taskId: input.objectId,
          objectFamily: "folder",
          scope: journalSpaceScope(input.spaceId),
          at: input.at,
          ...(input.inspectLifecycle ? { inspectLifecycle: true } : {}),
        }),
    })
    const request = (input: FolderHeadSeatInput) => ({
      objectId: input.folderId,
      spaceId: input.spaceId,
      ownerPrincipal: input.ownerPrincipal,
      at: new Date(0).toISOString(),
    })
    return FolderHeadSeat.of({
      ensure: (input) => seats.ensure(request(input)),
      take: (input, renewal) =>
        seats.take({
          ...request(input),
          ...(renewal === undefined ? {} : { renewal }),
        }),
      takeOver: (input) => seats.takeOver(request(input)),
      handOff: (input) =>
        seats.handOff({ ...request(input), target: input.target }),
      current: (input) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            resolveCurrentTaskFleetSeatDecision(facts, {
              taskId: input.folderId,
              objectFamily: "folder",
              scope: journalSpaceScope(input.spaceId),
              at: new Date(now).toISOString(),
            }),
          ),
          Effect.map(({ seat, binding }) => ({ seat, binding })),
        ),
      holder: (input) => folderHeadHolder(facts, input),
      unrecordedFork: (input) => seats.unrecordedFork(request(input)),
    })
  }),
)
