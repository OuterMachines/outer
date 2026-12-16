import { cancelAtTaskHolder } from "#outer/execution-host/task-job-control"
import { answerGatewayHandle } from "#outer/handles/peer"
import { answerAgentChild } from "#outer/task/core/agent-child-host"
import {
  answerVolumeOwner,
  answerVolumeControl,
  answerVolumeMove,
} from "#outer/folders/volume-owner"
import {
  DeclaredJobWorkReplySchema,
  DeclaredJobHandoffReplySchema,
  DeclaredJobResultReplySchema,
} from "@outer/gate/contracts/space-resources/job-peer"
import { answerVolumeProvider } from "#outer/folders/volume-provider"
import { answerJobFolder } from "#outer/folders/job-folder-peer"
import {
  answerDeclaredJob,
  answerTaskVolumePiece,
  answerTaskFile,
} from "#outer/execution-host/declared-job-peer"
import { answerResourceReader } from "#outer/spaces/resource-authority"
import { answerVolumePiece } from "#outer/folders/volume-storage"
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
import { Effect, Redacted, Schema } from "effect"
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
    "volume-piece.request",
    "volume-provider.request",
    "volume-owner.request",
    "volume-control.request",
    "volume-move.request",
    "folder-stage.request",
    "tool-folder-stage.request",
    "tool-job.request",
    "folder-bundle.request",
    "folder-commits.request",
    "declared-job-handoff.request",
    "declared-job-result.request",
    "task-job-cancel.request",
    "declared-job-capacity.request",
    "gateway-handle.request",
    "agent-child.request",
    "declared-job.request",
    "folder-mirror.request",
    "served-port.request",
    "computer-call-media.request",
    "computer-command.request",
    "computer-update.request",
    "computer-resync.request",
    "resource-file-piece.request",
    "resource-file.request",
    "resource-bindings.request",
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
      case "volume-piece.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("volume-piece.reply")(
          yield* answerVolumePiece(personId, input.peer, request),
          agreed,
        )
      }
      case "volume-provider.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("volume-provider.reply")(
          yield* answerVolumeProvider(personId, input.peer, request),
          agreed,
        )
      }
      case "volume-owner.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("volume-owner.reply")(
          yield* answerVolumeOwner(personId, input.peer, request),
          agreed,
        )
      }
      case "volume-control.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("volume-control.reply")(
          yield* answerVolumeControl(personId, input.peer, request),
          agreed,
        )
      }
      case "volume-move.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("volume-move.reply")(
          yield* answerVolumeMove(personId, input.peer, request),
          agreed,
        )
      }
      case "tool-folder-stage.request":
      case "folder-stage.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage(
          input.name === "tool-folder-stage.request"
            ? "tool-folder-stage.reply"
            : "folder-stage.reply",
        )(yield* answerJobFolder(personId, input.peer, request), agreed)
      }
      case "tool-job.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("tool-job.reply")(
          yield* answerDeclaredJob({
            toolService: true,
            personId,
            fromComputer: input.peer,
            message,
          }),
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
      case "task-job-cancel.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("task-job-cancel.reply")(
          yield* cancelAtTaskHolder(personId, request),
          agreed,
        )
      }
      case "declared-job-result.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        const response = yield* answerDeclaredJob({
          personId,
          fromComputer: input.peer,
          message,
        })
        const checked = yield* Schema.decodeUnknownEffect(
          DeclaredJobResultReplySchema,
          { onExcessProperty: "error" },
        )(response)
        return yield* encodePeerMessage("declared-job-result.reply")(
          checked,
          agreed,
        )
      }
      case "declared-job-handoff.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        const response = yield* answerDeclaredJob({
          personId,
          fromComputer: input.peer,
          message,
        })
        const checked = yield* Schema.decodeUnknownEffect(
          DeclaredJobHandoffReplySchema,
        )(response)
        return yield* encodePeerMessage("declared-job-handoff.reply")(
          checked,
          agreed,
        )
      }
      case "gateway-handle.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("gateway-handle.reply")(
          yield* answerGatewayHandle(personId, input.peer, request),
          agreed,
        )
      }
      case "agent-child.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("agent-child.reply")(
          yield* answerAgentChild(personId, input.peer, request),
          agreed,
        )
      }
      case "declared-job-capacity.request":
      case "declared-job.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        const response = yield* answerDeclaredJob({
          personId,
          fromComputer: input.peer,
          message,
        })
        const checked = yield* Schema.decodeUnknownEffect(
          DeclaredJobWorkReplySchema,
        )(response)
        return yield* encodePeerMessage(
          input.name === "declared-job-capacity.request"
            ? "declared-job-capacity.reply"
            : "declared-job.reply",
        )(checked, agreed)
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
      case "resource-file-piece.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        const response = yield* answerTaskVolumePiece({
          personId,
          fromComputer: input.peer,
          message,
        })
        return yield* encodePeerMessage("resource-file-piece.reply")(
          response,
          agreed,
        )
      }
      case "resource-file.request": {
        const message = yield* decodePeerMessage(input.name)(body, agreed)
        const response = yield* answerTaskFile({
          personId,
          fromComputer: input.peer,
          message,
        })
        return yield* encodePeerMessage("resource-file.reply")(response, agreed)
      }
      case "resource-bindings.request": {
        const request = yield* decodePeerMessage(input.name)(body, agreed)
        return yield* encodePeerMessage("resource-bindings.reply")(
          yield* answerResourceReader(personId, input.peer, request),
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
