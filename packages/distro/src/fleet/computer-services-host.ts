import { answerServedPort } from "#outer/network-options/served-port-answer"
import { answerFolderBundle } from "#outer/folders/folder-bundle-answer"
import { answerFolderCommits } from "#outer/commits/folder-commits"
import { FolderMirrors } from "#outer/folders/folder-mirrors"
import { JournalCommandRelay } from "#outer/fleet/journal-command-relay"
import type {
  ComputerResyncPeerReply,
  ComputerResyncPeerRequest,
  ComputerSetupPeerReplySchema,
  ComputerSetupPeerRequest,
  ComputerTranscriptionPeerReply,
  ComputerUpdatePeerReply,
  ComputerUpdatePeerRequest,
} from "@outer/gate/contracts/computer-setup"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  decodePeerMessage,
  encodePeerMessage,
} from "@outer/gate/contracts/peer-wire"
import type { PlacesChannelCallName } from "@outer/gate/contracts/place-peer"
import type {
  PlaceAdministratorPeerReplySchema,
  PlaceAdministratorPeerRequestSchema,
} from "@outer/gate/contracts/space-messages"
import { Effect, Redacted } from "effect"
import { answerComputerTranscription } from "#outer/apps/services/transcription-service"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import { answerSpaceVmRebuild } from "#outer/fleet/computer-status-answer"
import { answerComputerStorage } from "#outer/fleet/computer-storage"
import { answerPasswordCheck } from "#outer/fleet/password-on-other-computers"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import { refreshStatusForOwner } from "#outer/lead/computer-status-object"
import { resyncComputerTasks } from "#outer/lead/task-sync-faults"
import { answerNetworkOptions } from "#outer/network-options/peer"
import { answerDevicePairingPeer } from "#outer/pairing/device-pairings-on-holder"
import { answerCallMediaFromPeer } from "#outer/task/invocation/runtime/call-media-relay"

type ComputerSetupPeerReply = typeof ComputerSetupPeerReplySchema.Type
type PlaceAdministratorPeerReply = typeof PlaceAdministratorPeerReplySchema.Type
type PlaceAdministratorPeerRequest =
  typeof PlaceAdministratorPeerRequestSchema.Type

export type ComputerServiceCallName = Exclude<
  PlacesChannelCallName,
  "place.request" | "place-copy.request" | "place-notice.request"
>

export const COMPUTER_SERVICE_CALL_NAMES: ReadonlySet<PlacesChannelCallName> =
  new Set<ComputerServiceCallName>([
    "computer-password-check.request",
    "computer-setup.request",
    "network-options.request",
    "device-pairing.request",
    "computer-transcription.request",
    "place-administrator.request",
    "space-vm-rebuild.request",
    "computer-storage.request",
    "folder-bundle.request",
    "folder-commits.request",
    "folder-mirror.request",
    "served-port.request",
    "computer-call-media.request",
    "computer-command.request",
    "computer-update.request",
    "computer-resync.request",
  ])

const ownerAsks = (input: {
  readonly personId: string
  readonly person: Parameters<typeof ownerPrincipalRefsEqual>[1]
}) =>
  Effect.gen(function* () {
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    return (
      owner !== null &&
      owner.contextIdentityId === input.personId &&
      ownerPrincipalRefsEqual(owner, input.person)
    )
  })

const answerSetup = (input: {
  readonly personId: string
  readonly request: ComputerSetupPeerRequest
}) =>
  Effect.gen(function* () {
    const { request } = input
    if (
      !(yield* ownerAsks({ personId: input.personId, person: request.person }))
    )
      return {
        kind: "refused",
        message: "Only the person whose computer this is can set it up.",
      } satisfies ComputerSetupPeerReply
    const setup = yield* ComputerSetup
    if (request.action === "retry") {
      yield* setup.retry(request.pluginId).pipe(Effect.ignore)
      return { kind: "accepted" } satisfies ComputerSetupPeerReply
    }
    const entered = Redacted.make(request.password)
    const attachments = yield* SpacePlaceAttachments
    const provisioner = (yield* attachments.provisioning.provisioners).find(
      (candidate) => candidate.pluginId === request.pluginId,
    )
    const refused =
      provisioner === undefined
        ? yield* setup.enterPassword(entered).pipe(
            Effect.as(null),
            Effect.catch((cause) => Effect.succeed(cause.message)),
          )
        : yield* attachments.provisioning
            .administratorPassword({
              placeId: provisioner.place.placeId,
              password: entered,
            })
            .pipe(
              Effect.as(null),
              Effect.catch((cause) => Effect.succeed(cause.message)),
            )
    return refused === null
      ? ({ kind: "accepted" } satisfies ComputerSetupPeerReply)
      : ({ kind: "refused", message: refused } satisfies ComputerSetupPeerReply)
  })

const answerPlaceAdministrator = (input: {
  readonly personId: string
  readonly request: PlaceAdministratorPeerRequest
}) =>
  Effect.gen(function* () {
    const { request } = input
    if (
      !(yield* ownerAsks({ personId: input.personId, person: request.person }))
    )
      return {
        kind: "refused",
        message:
          "Only the person whose computer this is can enter its administrator password.",
      } satisfies PlaceAdministratorPeerReply
    return yield* (yield* SpacePlaceAttachments).provisioning
      .administratorPassword({
        placeId: request.placeId,
        password: Redacted.make(request.password),
      })
      .pipe(
        Effect.as<PlaceAdministratorPeerReply>({ kind: "accepted" }),
        Effect.catchTag("PlaceProvisioningError", (error) =>
          Effect.succeed<PlaceAdministratorPeerReply>({
            kind: "refused",
            message: error.message,
          }),
        ),
      )
  })

const answerUpdate = (input: {
  readonly personId: string
  readonly request: ComputerUpdatePeerRequest
}) =>
  Effect.gen(function* () {
    if (
      !(yield* ownerAsks({
        personId: input.personId,
        person: input.request.person,
      }))
    )
      return {
        kind: "refused",
        message: "A computer updates only for its own person.",
      } satisfies ComputerUpdatePeerReply
    const updater = yield* OwnOuterUpdater
    return yield* (
      input.request.action === "update" ? updater.update : updater.check
    ).pipe(
      Effect.as<ComputerUpdatePeerReply>({ kind: "accepted" }),
      Effect.catchTag("OwnOuterUpdateRefused", (refused) =>
        Effect.succeed<ComputerUpdatePeerReply>({
          kind: "refused",
          message: refused.message,
        }),
      ),
    )
  })

const answerResync = (input: {
  readonly personId: string
  readonly request: ComputerResyncPeerRequest
}) =>
  Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.personId)
      return {
        kind: "refused",
        message: "A computer resyncs only for its own person.",
      } satisfies ComputerResyncPeerReply
    const database = yield* SqliteGatewayDatabase
    const owner = input.request.person
    yield* resyncComputerTasks(database, leadOwnerId(owner))
    yield* Effect.forkDetach(refreshStatusForOwner(owner))
    return { kind: "accepted" } satisfies ComputerResyncPeerReply
  })

export const answerComputerServiceCall = (input: {
  readonly name: ComputerServiceCallName
  readonly body: unknown
  readonly agreed: number
  readonly personId: string
  readonly peer: string
}) =>
  Effect.gen(function* () {
    const { agreed, body, personId } = input
    switch (input.name) {
      case "computer-password-check.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-password-check.reply")(
          yield* answerPasswordCheck({
            askingPersonId: personId,
            askingComputerId: input.peer,
            request,
          }),
          agreed,
        )
      }
      case "computer-setup.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-setup.reply")(
          yield* answerSetup({ personId, request }),
          agreed,
        )
      }
      case "network-options.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("network-options.reply")(
          yield* answerNetworkOptions({ askingPersonId: personId, request }),
          agreed,
        )
      }
      case "device-pairing.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("device-pairing.reply")(
          yield* answerDevicePairingPeer({
            askingPersonId: personId,
            askingComputerId: input.peer,
            request,
          }),
          agreed,
        )
      }
      case "computer-transcription.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-transcription.reply")(
          request.person.contextIdentityId === personId
            ? yield* answerComputerTranscription(request)
            : ({
                kind: "refused",
                message: "A computer passes on only its own person's clips.",
              } satisfies ComputerTranscriptionPeerReply),
          agreed,
        )
      }
      case "place-administrator.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("place-administrator.reply")(
          yield* answerPlaceAdministrator({ personId, request }),
          agreed,
        )
      }
      case "space-vm-rebuild.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("space-vm-rebuild.reply")(
          yield* answerSpaceVmRebuild({ askingPersonId: personId, request }),
          agreed,
        )
      }
      case "served-port.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("served-port.reply")(
          yield* answerServedPort(personId, request),
          agreed,
        )
      }
      case "folder-bundle.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("folder-bundle.reply")(
          yield* answerFolderBundle(personId, input.peer, request),
          agreed,
        )
      }
      case "folder-commits.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("folder-commits.reply")(
          yield* answerFolderCommits({ personId, folderId: request.folderId }),
          agreed,
        )
      }
      case "folder-mirror.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        const mirrors = yield* Effect.serviceOption(FolderMirrors)
        const reply =
          mirrors._tag === "Some"
            ? yield* mirrors.value.answerPeer(personId, request)
            : ({
                kind: "refused",
                message:
                  "Folder mirror service is unavailable on this computer.",
              } as const)
        return yield* encodePeerMessage("folder-mirror.reply")(reply, agreed)
      }
      case "computer-storage.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-storage.reply")(
          yield* answerComputerStorage({ askingPersonId: personId, request }),
          agreed,
        )
      }
      case "computer-command.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        const owner = request.target.owner
        const reply =
          owner.kind === "context_identity" &&
          (yield* ownerAsks({ personId, person: owner }))
            ? yield* (yield* JournalCommandRelay).receiveFromComputer(
                input.peer,
                request,
              )
            : {
                kind: "unauthorized" as const,
                message:
                  "Only this computer's owner may send it a command through their lead.",
              }
        return yield* encodePeerMessage("computer-command.reply")(reply, agreed)
      }
      case "computer-update.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-update.reply")(
          yield* answerUpdate({ personId, request }),
          agreed,
        )
      }
      case "computer-resync.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("computer-resync.reply")(
          yield* answerResync({ personId, request }),
          agreed,
        )
      }
    }
    const request = yield* decodePeerMessage(input.name)(body, agreed)
    return yield* encodePeerMessage("computer-call-media.reply")(
      yield* answerCallMediaFromPeer({ personId, request }),
      agreed,
    )
  })
