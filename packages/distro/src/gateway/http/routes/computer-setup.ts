import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { answerSpacePlaceRunning } from "#outer/execution-host/place-running"
import {
  ComputerSetupChangeInputSchema,
  ComputerSetupOverviewSchema,
  ComputerSetupPasswordInputSchema,
  ComputerSetupPeerReplySchema,
  ComputerStorageReportSchema,
  ComputerTranscriptionPeerReplySchema,
} from "@outer/gate/contracts/computer-setup"
import { answerCallMediaFromPeer } from "#outer/task/invocation/runtime/call-media-relay"
import { recheckPluginSetup } from "#outer/fleet/plugin-setup-rechecks"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { ComputerAuthContextSchema } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Redacted, Schema } from "effect"
import { answerComputerTranscription } from "#outer/apps/services/transcription-service"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { answerPasswordCheck } from "#outer/fleet/password-on-other-computers"
import {
  changeComputerSetup,
  computerSetupOverview,
  enterComputerSetupPassword,
} from "#outer/fleet/computer-setup-overview"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import {
  answerComputerStatus,
  answerSpaceVmRebuild,
  answerSpaceVmSetupStatus,
  receiveComputerStatusChanged,
} from "#outer/fleet/computer-status-answer"
import {
  answerComputerStorage,
  computerStorage,
} from "#outer/fleet/computer-storage"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import {
  encodePeerReply,
  peerReplyForOlder,
} from "#outer/gateway/http/peer-reply"
import {
  arrivedEncryptedOrOnMain,
  requestUrl,
} from "#outer/gateway/http/fields"
import {
  badRequest,
  jsonResponse,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import {
  type GatewayNonApiHandlers,
  type GatewayOperationHandlers,
  type GatewayRouteContext,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

const decodeChange = Schema.decodeUnknownEffect(
  ComputerSetupChangeInputSchema,
  {
    onExcessProperty: "error",
  },
)
const decodePassword = Schema.decodeUnknownEffect(
  ComputerSetupPasswordInputSchema,
  { onExcessProperty: "error" },
)
const decodeSetupPeer = decodePeerMessage("computer-setup.request")
const decodeStoragePeer = decodePeerMessage("computer-storage.request")
const decodePasswordCheckPeer = decodePeerMessage(
  "computer-password-check.request",
)
const decodeStatusPeer = decodePeerMessage("computer-status.request")
const decodeStatusChangedPeer = decodePeerMessage("computer-status.changed")
const decodeVmRebuildPeer = decodePeerMessage("space-vm-rebuild.request")
const decodeTranscriptionPeer = decodePeerMessage(
  "computer-transcription.request",
)

function overviewResponse(context: GatewayRouteContext, personId: string) {
  return Effect.gen(function* () {
    return ok(
      context.request,
      context.options,
      yield* Schema.encodeEffect(ComputerSetupOverviewSchema)(
        yield* computerSetupOverview({ personId }),
      ),
    )
  })
}

function readComputerSetup(context: GatewayRouteContext) {
  return Effect.gen(function* () {
    const personId = context.auth?.personId
    if (personId === undefined)
      return unauthorized(
        context.request,
        context.options,
        "Sign in to see your computers.",
      )
    yield* recheckPluginSetup(null)
    return yield* overviewResponse(context, personId)
  })
}

function changeSetup(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const body = yield* readJsonBody(request).pipe(
      Effect.flatMap(decodeChange),
      Effect.option,
    )
    if (Option.isNone(body))
      return badRequest(
        request,
        options,
        "Say what to change: install, remove or retry with a computer, or every_computer or only_chosen.",
      )
    const refused = yield* changeComputerSetup({
      personId,
      pluginId: routeParameter(input, "pluginId"),
      input: body.value,
    }).pipe(
      Effect.as(null),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    )
    if (refused !== null) return badRequest(request, options, refused)
    return yield* overviewResponse(input, personId)
  })
}

function enterPassword(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const body = yield* readJsonBody(request).pipe(
      Effect.flatMap(decodePassword),
      Effect.option,
    )
    if (Option.isNone(body))
      return badRequest(
        request,
        options,
        "Name the computer and give its administrator password.",
      )
    if (!arrivedEncryptedOrOnMain(request))
      return badRequest(
        request,
        options,
        "An administrator password is only accepted over an encrypted connection or on this computer.",
      )
    const refused = yield* enterComputerSetupPassword({
      personId,
      pluginId: routeParameter(input, "pluginId"),
      computerId: body.value.computerId,
      password: Redacted.make(body.value.password),
    }).pipe(
      Effect.as(null),
      Effect.catch((cause) => Effect.succeed(cause.message)),
    )
    if (refused !== null) return badRequest(request, options, refused)
    return yield* overviewResponse(input, personId)
  })
}

function readComputerStorage(input: GatewayRouteInput) {
  const { request, options } = input
  return Effect.gen(function* () {
    const personId = input.auth?.personId
    if (personId === undefined)
      return unauthorized(request, options, "Sign in to see your computers.")
    const report = yield* computerStorage({
      personId,
      computerId: routeParameter(input, "computerId"),
      refresh: requestUrl(request).searchParams.get("refresh") === "true",
    }).pipe(
      Effect.map((value) => ({ kind: "measured", value }) as const),
      Effect.catchTag("ComputerStorageRefused", (cause) =>
        Effect.succeed({ kind: "refused", message: cause.message } as const),
      ),
    )
    if (report.kind === "refused")
      return badRequest(request, options, report.message)
    return ok(
      request,
      options,
      yield* Schema.encodeEffect(ComputerStorageReportSchema)(report.value),
    )
  })
}

export const computerSetupOperations = {
  "users.me.computerSetup.get": readComputerSetup,
  "users.me.computerSetup.change": changeSetup,
  "users.me.computerSetup.password": enterPassword,
  "users.me.computerStorage.get": readComputerStorage,
} satisfies GatewayOperationHandlers

export const peerAuthenticated = (context: GatewayRouteContext, what: string) =>
  Effect.gen(function* () {
    const { request, options } = context
    const auth = yield* Schema.decodeUnknownEffect(ComputerAuthContextSchema)(
      context.auth,
    ).pipe(Effect.option)
    if (Option.isNone(auth))
      return {
        refused: unauthorized(
          request,
          options,
          `${what} reaches this computer only from another computer of the person it belongs to.`,
        ),
      } as const
    const refusal = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.value.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (refusal !== null)
      return { refused: jsonResponse(request, options, refusal, 426) } as const
    if (!arrivedEncryptedOrOnMain(request))
      return {
        refused: badRequest(
          request,
          options,
          `${what} is only accepted over an encrypted connection or on this computer.`,
        ),
      } as const
    return { auth: auth.value } as const
  })

function setupFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A setup request")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeSetupPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the plugin and what to do.",
      )
    const reply = (answer: typeof ComputerSetupPeerReplySchema.Type) =>
      jsonResponse(
        request,
        options,
        peerReplyForOlder("computer-setup.reply", answer, request.headers),
      )
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    if (
      owner === null ||
      owner.contextIdentityId !== checked.auth.personId ||
      !ownerPrincipalRefsEqual(owner, asked.value.person)
    )
      return reply({
        kind: "refused",
        message: "Only the person whose computer this is can set it up.",
      })
    const setup = yield* ComputerSetup
    const attachments = yield* SpacePlaceAttachments
    if (asked.value.action === "retry") {
      yield* setup.retry(asked.value.pluginId).pipe(Effect.ignore)
      return reply({ kind: "accepted" })
    }
    const entered = Redacted.make(asked.value.password)
    const provisioner = (yield* attachments.provisioning.provisioners).find(
      (candidate) => candidate.pluginId === asked.value.pluginId,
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
      ? reply({ kind: "accepted" })
      : reply({ kind: "refused", message: refused })
  })
}

function transcriptionFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A clip")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeTranscriptionPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the Space, the service and the audio.",
      )
    const reply = (answer: typeof ComputerTranscriptionPeerReplySchema.Type) =>
      jsonResponse(
        request,
        options,
        peerReplyForOlder(
          "computer-transcription.reply",
          answer,
          request.headers,
        ),
      )
    if (asked.value.person.contextIdentityId !== checked.auth.personId)
      return reply({
        kind: "refused",
        message: "A computer passes on only its own person's clips.",
      })
    return reply(yield* answerComputerTranscription(asked.value))
  })
}

const decodeCallMediaPeer = decodePeerMessage("computer-call-media.request")

function callMediaFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A call's offer")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeCallMediaPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the call's Task and Attempt, and the device's offer.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "computer-call-media.reply",
        yield* answerCallMediaFromPeer({
          personId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

function storageFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A storage request")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeStoragePeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(request, options, "Name the person asking.")
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "computer-storage.reply",
        yield* answerComputerStorage({
          askingPersonId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

function passwordCheckFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A password check")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodePasswordCheckPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person and the password to check.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "computer-password-check.reply",
        yield* answerPasswordCheck({
          askingPersonId: checked.auth.personId,
          askingComputerId: checked.auth.computerId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

function statusFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A status request")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeStatusPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(request, options, "Name the person and what to ask.")
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "computer-status.reply",
        yield* answerComputerStatus({
          askingPersonId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

function statusChangedFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A status notice")
    if ("refused" in checked) return checked.refused
    const told = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeStatusChangedPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(told))
      return badRequest(request, options, "Name the person and what changed.")
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "computer-status.changed-reply",
        yield* receiveComputerStatusChanged({
          askingPersonId: checked.auth.personId,
          fromComputerId: checked.auth.computerId,
          notice: told.value,
        }),
        request.headers,
      ),
    )
  })
}

function vmRebuildFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A Rebuild")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeVmRebuildPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the Space and the VM place.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "space-vm-rebuild.reply",
        yield* answerSpaceVmRebuild({
          askingPersonId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

const decodePlaceRunningPeer = decodePeerMessage("space-place-running.request")

function placeRunningFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A place read")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodePlaceRunningPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the Space and the place.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "space-place-running.reply",
        yield* answerSpacePlaceRunning({
          askingPersonId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

const decodeVmSetupStatusPeer = decodePeerMessage(
  "space-vm-setup-status.request",
)

function vmSetupStatusFromPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(context, "A VM setup read")
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodeVmSetupStatusPeer(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person, the Space and the VM place.",
      )
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply(
        "space-vm-setup-status.reply",
        yield* answerSpaceVmSetupStatus({
          askingPersonId: checked.auth.personId,
          request: asked.value,
        }),
        request.headers,
      ),
    )
  })
}

export const computerSetupNonApiRoutes = {
  "computers.computerSetup": setupFromPeer,
  "computers.computerStatus": statusFromPeer,
  "computers.computerStatusChanged": statusChangedFromPeer,
  "computers.spaceVmRebuild": vmRebuildFromPeer,
  "computers.spaceVmSetupStatus": vmSetupStatusFromPeer,
  "computers.spacePlaceRunning": placeRunningFromPeer,
  "computers.computerStorage": storageFromPeer,
  "computers.passwordCheck": passwordCheckFromPeer,
  "computers.computerTranscription": transcriptionFromPeer,
  "computers.callMedia": callMediaFromPeer,
} satisfies GatewayNonApiHandlers
