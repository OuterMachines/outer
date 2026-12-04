import type { PlatformError } from "effect/PlatformError"
import {
  drivePresentationCell,
  PresentationCellDriverHostBinding,
} from "@outer/constellation/presentation-cell-driver"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  PresentationActionEnvelopeSchema,
  type PresentationActionDeclaration,
  type PresentationActionEnvelope,
  type PresentationActionRefusal,
} from "@outer/gate/contracts/presentation-action"
import {
  canonicalPresentationJson,
  presentationContentAddress,
} from "@outer/services/presentation"
import {
  PRESENTATION_CELL_SECURITY_PROFILE,
  PresentationCellChannelFrameSchema,
  type PresentationCellChannelFrame,
  type PresentationCellRefusal,
} from "@outer/services/presentation-cell"
import { webDigest } from "@outer/utils/web-crypto"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import * as Crypto from "@outer/utils/crypto"

const PRESENTATION_CELL_BOOTSTRAP_READY_KIND =
  "outer.presentation-cell.bootstrap-ready.v1" as const
const PRESENTATION_CELL_BOOTSTRAP_KIND =
  "outer.presentation-cell.bootstrap.v1" as const

type PresentationCellDriverInput = Omit<
  Parameters<typeof drivePresentationCell>[0],
  "binding"
>

type PresentationCellDriverFailure =
  | PresentationCellRefusal
  | PresentationActionRefusal
  | PlatformError

export interface OuterClientPresentationCellProducer {
  readonly frameIngress: {
    readonly install: Effect.Effect<void>
    readonly publish: (
      frame: PresentationCellChannelFrame,
    ) => Effect.Effect<void>
  }
  readonly frameEgress: {
    readonly take: Effect.Effect<PresentationCellChannelFrame>
  }
  readonly actionEnvelopeIngress: {
    readonly install: Effect.Effect<void>
    readonly decodeInput: (
      declaration: PresentationActionDeclaration,
      input: GatewayRecord,
    ) => Effect.Effect<GatewayRecord>
    readonly publish: (
      envelope: PresentationActionEnvelope,
    ) => Effect.Effect<void>
  }
}

export interface OuterClientPresentationCellPhysicalIdentity {
  readonly wrapperRuntimeFingerprint: `sha256:${string}`
  readonly shellAdapterFingerprint: `sha256:${string}`
  readonly platformSecurityAdapterFingerprint: `sha256:${string}`
  readonly securityProfileFingerprint: `sha256:${string}`
  readonly cspFingerprint: `sha256:${string}`
  readonly permissionsPolicyFingerprint: `sha256:${string}`
}

export interface OuterClientPresentationCellHostCensus {
  readonly phase: "open" | "closed"
  readonly activeOccurrences: number
  readonly listeners: number
  readonly queues: number
  readonly workers: number
  readonly frames: number
}

interface PresentationCellPhysicalAttachment {
  container: HTMLElement
  readonly iframe: HTMLIFrameElement
  readonly channel: MessageChannel
  listeners: Array<{
    readonly target: EventTarget
    readonly type: string
    readonly listener: EventListener
  }>
  resizeObserver: ResizeObserver | undefined
  portPhase: "awaiting-transfer" | "awaiting-ready" | "ready" | "closed"
}

type AttachmentEvent =
  | { readonly kind: "attach"; readonly container: HTMLElement }
  | { readonly kind: "detach"; readonly container: HTMLElement }

interface PresentationCellOccurrenceRecord {
  phase: "open" | "closing" | "closed"
  acceptingAttachments: boolean
  readonly input: PresentationCellDriverInput
  readonly producer: OuterClientPresentationCellProducer
  readonly guestFrames: Queue.Queue<PresentationCellChannelFrame>
  readonly guestActions: Queue.Queue<PresentationActionEnvelope>
  readonly attachmentEvents: Queue.Queue<AttachmentEvent>
  readonly physicalTerminal: Deferred.Deferred<void>
  readonly portReady: Deferred.Deferred<MessagePort>
  readonly closeSettlement: Deferred.Deferred<
    void,
    PresentationCellDriverFailure
  >
  physicalTerminalState: "pending" | "released" | "failed"
  attachment: PresentationCellPhysicalAttachment | undefined
  driverFiber: Fiber.Fiber<void, PresentationCellDriverFailure> | undefined
  driverSupervisor: Fiber.Fiber<void> | undefined
  attachmentWorker: Fiber.Fiber<void> | undefined
}

interface PresentationCellHostRecord {
  phase: "open" | "closing" | "closed"
  readonly permit: Semaphore.Semaphore
  readonly scope: Scope.Closeable
  readonly closeSettlement: Deferred.Deferred<
    void,
    PresentationCellDriverFailure
  >
  readonly identity: OuterClientPresentationCellPhysicalIdentity
  current: OuterClientPresentationCellOccurrence | undefined
  readonly occurrences: Set<OuterClientPresentationCellOccurrence>
}

const hostRecords = new WeakMap<
  OuterClientPresentationCellHost,
  PresentationCellHostRecord
>()

const occurrenceRecords = new WeakMap<
  OuterClientPresentationCellOccurrence,
  PresentationCellOccurrenceRecord
>()

export class OuterClientPresentationCellHost {
  private constructor() {}

  static make(record: PresentationCellHostRecord) {
    const host = new OuterClientPresentationCellHost()
    hostRecords.set(host, record)
    return Object.freeze(host)
  }
}

export class OuterClientPresentationCellOccurrence {
  private constructor() {}

  static make(record: PresentationCellOccurrenceRecord) {
    const occurrence = new OuterClientPresentationCellOccurrence()
    occurrenceRecords.set(occurrence, record)
    return Object.freeze(occurrence)
  }
}

export const OUTER_CLIENT_PRESENTATION_CELL_SANDBOX = "allow-scripts"

export const OUTER_CLIENT_PRESENTATION_CELL_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "connect-src 'none'",
  "font-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "img-src 'none'",
  "manifest-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'none'",
  "worker-src 'none'",
].join("; ")

const deniedPermissionFeatures = [
  "accelerometer",
  "ambient-light-sensor",
  "autoplay",
  "battery",
  "bluetooth",
  "camera",
  "clipboard-read",
  "clipboard-write",
  "display-capture",
  "document-domain",
  "encrypted-media",
  "fullscreen",
  "gamepad",
  "geolocation",
  "gyroscope",
  "hid",
  "idle-detection",
  "local-fonts",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "picture-in-picture",
  "screen-wake-lock",
  "serial",
  "storage-access",
  "usb",
  "web-share",
  "window-management",
  "xr-spatial-tracking",
]

export const OUTER_CLIENT_PRESENTATION_CELL_PERMISSIONS_POLICY =
  deniedPermissionFeatures.map((feature) => `${feature} 'none'`).join("; ")

const PresentationCellBootstrapReadySchema = Schema.Struct({
  kind: Schema.Literal(PRESENTATION_CELL_BOOTSTRAP_READY_KIND),
})

const wrapperSource = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OUTER_CLIENT_PRESENTATION_CELL_CSP}"><meta name="referrer" content="no-referrer"></head><body><script>(()=>{"use strict";let port;let bundleUrl;const close=()=>{if(bundleUrl!==undefined){URL.revokeObjectURL(bundleUrl);bundleUrl=undefined}if(port!==undefined){port.close();port=undefined}};addEventListener("message",event=>{if(port!==undefined||event.source!==parent||event.data?.kind!=="${PRESENTATION_CELL_BOOTSTRAP_KIND}"||event.ports.length!==1)return;port=event.ports[0];port.onmessage=async message=>{const frame=message.data;if(frame?.direction!=="host_to_cell"||frame?.payload?.kind!=="bundle")return;try{const binary=atob(frame.payload.bytesBase64);const bytes=Uint8Array.from(binary,value=>value.charCodeAt(0));bundleUrl=URL.createObjectURL(new Blob([bytes],{type:"text/javascript"}));const module=await import(bundleUrl);URL.revokeObjectURL(bundleUrl);bundleUrl=undefined;if(typeof module.default!=="function")throw new Error("Presentation bundle has no default activation.");await module.default(port)}catch(error){port.postMessage({schemaVersion:frame.schemaVersion,leaseId:frame.leaseId,leaseEpoch:frame.leaseEpoch,principalFingerprint:frame.principalFingerprint,sequence:frame.sequence+1,direction:"cell_to_host",payload:{kind:"runtime_error",errorClass:"bundle_bootstrap",message:error instanceof Error?error.message.slice(0,4096):"Presentation bundle bootstrap failed."}});close()}};port.start();event.ports[0].postMessage({kind:"${PRESENTATION_CELL_BOOTSTRAP_READY_KIND}"})},{once:true});addEventListener("pagehide",close,{once:true})})();</script></body></html>`

const combineCauses = <E>(
  causes: ReadonlyArray<Cause.Cause<E>>,
): Cause.Cause<E> | undefined => {
  const [first, ...rest] = causes
  return first === undefined
    ? undefined
    : rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

const retainedCauses = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
    ? [exit.cause]
    : []

const physicalFailureFirst = <E>(
  physicalCause: Cause.Cause<never>,
  driverExit: Exit.Exit<void, E>,
): Exit.Exit<void, E> => {
  if (Exit.isSuccess(driverExit)) return Exit.failCause(physicalCause)
  const physicalReasons = physicalCause.reasons
  const driverReasons = driverExit.cause.reasons.filter((driverReason) => {
    if (Cause.isInterruptReason(driverReason)) return false
    return !physicalReasons.some((physicalReason) => {
      if (
        Cause.isDieReason(driverReason) &&
        Cause.isDieReason(physicalReason)
      ) {
        return driverReason.defect === physicalReason.defect
      }
      if (
        Cause.isFailReason(driverReason) &&
        Cause.isFailReason(physicalReason)
      ) {
        return driverReason.error === physicalReason.error
      }
      return false
    })
  })
  return Exit.failCause(
    Cause.fromReasons([...physicalReasons, ...driverReasons]),
  )
}

const contentFingerprint = (bytes: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      const digest = await webDigest(globalThis.crypto, "SHA-256", bytes)
      return `sha256:${Array.from(digest)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")}`
    },
    catch: (cause) =>
      new Error("Presentation bundle hashing failed.", { cause }),
  })

const decodeBase64 = (value: string): Uint8Array =>
  Uint8Array.from(globalThis.atob(value), (character) =>
    character.charCodeAt(0),
  )

const makePhysicalIdentity = Effect.gen(function* () {
  const wrapperRuntimeFingerprint = yield* presentationContentAddress({
    id: "outer.client.presentation-cell-wrapper",
    version: 1,
    source: wrapperSource,
  })
  const shellAdapterFingerprint = yield* presentationContentAddress({
    id: "outer.client.presentation-cell-host",
    version: 1,
  })
  const platformSecurityAdapterFingerprint = yield* presentationContentAddress({
    sandbox: OUTER_CLIENT_PRESENTATION_CELL_SANDBOX,
    csp: OUTER_CLIENT_PRESENTATION_CELL_CSP,
    permissionsPolicy: OUTER_CLIENT_PRESENTATION_CELL_PERMISSIONS_POLICY,
  })
  const securityProfileFingerprint = yield* presentationContentAddress(
    PRESENTATION_CELL_SECURITY_PROFILE,
  )
  const cspFingerprint = yield* presentationContentAddress(
    OUTER_CLIENT_PRESENTATION_CELL_CSP,
  )
  const permissionsPolicyFingerprint = yield* presentationContentAddress(
    OUTER_CLIENT_PRESENTATION_CELL_PERMISSIONS_POLICY,
  )
  return Object.freeze({
    wrapperRuntimeFingerprint,
    shellAdapterFingerprint,
    platformSecurityAdapterFingerprint,
    securityProfileFingerprint,
    cspFingerprint,
    permissionsPolicyFingerprint,
  })
})

const signalPhysicalTerminal = (
  record: PresentationCellOccurrenceRecord,
  error?: Error,
) => {
  if (record.physicalTerminalState !== "pending") return false
  record.physicalTerminalState = error === undefined ? "released" : "failed"
  Deferred.doneUnsafe(
    record.physicalTerminal,
    error === undefined ? Effect.void : Effect.die(error),
  )
  return true
}

const terminalizePhysicalOccurrence = (
  record: PresentationCellOccurrenceRecord,
  error: Error,
) => {
  record.acceptingAttachments = false
  signalPhysicalTerminal(record, error)
}

const updatePhysicalState = (
  attachment: PresentationCellPhysicalAttachment,
  phase: string,
) => {
  attachment.container.dataset.presentationCellPhase = phase
  attachment.container.dataset.presentationCellFocused =
    attachment.container.ownerDocument.activeElement === attachment.iframe
      ? "true"
      : "false"
  attachment.container.dataset.presentationCellVisible =
    attachment.container.ownerDocument.visibilityState === "hidden"
      ? "false"
      : "true"
  attachment.container.dataset.presentationCellWidth = String(
    attachment.container.clientWidth,
  )
  attachment.container.dataset.presentationCellHeight = String(
    attachment.container.clientHeight,
  )
}

const removePhysicalListeners = (
  attachment: PresentationCellPhysicalAttachment,
) => {
  for (const { target, type, listener } of attachment.listeners) {
    target.removeEventListener(type, listener)
  }
  attachment.resizeObserver?.disconnect()
  attachment.listeners = []
  attachment.resizeObserver = undefined
}

const closePhysicalAttachment = (record: PresentationCellOccurrenceRecord) =>
  Effect.sync(() => {
    const attachment = record.attachment
    if (attachment === undefined) return
    removePhysicalListeners(attachment)
    attachment.portPhase = "closed"
    attachment.channel.port1.onmessage = null
    attachment.channel.port1.close()
    attachment.channel.port2.close()
    attachment.iframe.remove()
    delete attachment.container.dataset.presentationCellPhase
    delete attachment.container.dataset.presentationCellFocused
    delete attachment.container.dataset.presentationCellVisible
    delete attachment.container.dataset.presentationCellWidth
    delete attachment.container.dataset.presentationCellHeight
    record.attachment = undefined
  })

const installPhysicalListeners = (
  record: PresentationCellOccurrenceRecord,
  attachment: PresentationCellPhysicalAttachment,
) => {
  const document = attachment.container.ownerDocument
  const listen = (
    target: EventTarget,
    type: string,
    listener: EventListener,
  ) => {
    target.addEventListener(type, listener)
    attachment.listeners.push({ target, type, listener })
  }
  const refresh = () => {
    if (record.attachment === attachment) {
      updatePhysicalState(attachment, "mounted")
    }
  }
  listen(attachment.iframe, "focus", refresh)
  listen(attachment.iframe, "blur", refresh)
  listen(document, "visibilitychange", refresh)
  if (document.defaultView !== null) {
    listen(document.defaultView, "focus", refresh)
    listen(document.defaultView, "blur", refresh)
    listen(document.defaultView, "resize", refresh)
  }
  listen(attachment.iframe, "error", () =>
    terminalizePhysicalOccurrence(
      record,
      new Error("Presentation Cell iframe failed."),
    ),
  )
  if (attachment.portPhase === "awaiting-transfer") {
    listen(attachment.iframe, "load", () => {
      if (attachment.portPhase !== "awaiting-transfer") return
      const target = attachment.iframe.contentWindow
      if (target === null) {
        terminalizePhysicalOccurrence(
          record,
          new Error("Presentation Cell iframe has no content window."),
        )
        return
      }
      attachment.portPhase = "awaiting-ready"
      try {
        target.postMessage(
          Object.freeze({ kind: PRESENTATION_CELL_BOOTSTRAP_KIND }),
          { targetOrigin: "*", transfer: [attachment.channel.port2] },
        )
      } catch (cause) {
        terminalizePhysicalOccurrence(
          record,
          new Error("Presentation Cell port transfer failed.", { cause }),
        )
      }
    })
  }
  attachment.resizeObserver =
    typeof globalThis.ResizeObserver === "undefined"
      ? undefined
      : new globalThis.ResizeObserver(refresh)
  attachment.resizeObserver?.observe(attachment.container)
}

const createPhysicalAttachment = (
  record: PresentationCellOccurrenceRecord,
  container: HTMLElement,
): PresentationCellPhysicalAttachment => {
  const iframe = container.ownerDocument.createElement("iframe")
  iframe.setAttribute("sandbox", OUTER_CLIENT_PRESENTATION_CELL_SANDBOX)
  iframe.setAttribute(
    "allow",
    OUTER_CLIENT_PRESENTATION_CELL_PERMISSIONS_POLICY,
  )
  iframe.setAttribute("referrerpolicy", "no-referrer")
  iframe.setAttribute("title", "Plugin presentation")
  iframe.setAttribute("aria-label", "Plugin presentation")
  iframe.srcdoc = wrapperSource
  const channel = new MessageChannel()
  const attachment: PresentationCellPhysicalAttachment = {
    container,
    iframe,
    channel,
    listeners: [],
    resizeObserver: undefined,
    portPhase: "awaiting-transfer",
  }
  channel.port1.onmessage = (event) => {
    if (attachment.portPhase === "awaiting-transfer") {
      terminalizePhysicalOccurrence(
        record,
        new Error(
          "Presentation Cell guest emitted a value before port transfer.",
        ),
      )
      return
    }
    if (attachment.portPhase === "awaiting-ready") {
      const ready = Schema.decodeUnknownExit(
        PresentationCellBootstrapReadySchema,
        { onExcessProperty: "error" },
      )(event.data)
      if (Exit.isFailure(ready)) {
        terminalizePhysicalOccurrence(
          record,
          new Error(
            "Presentation Cell guest emitted an invalid bootstrap acknowledgement.",
          ),
        )
        return
      }
      attachment.portPhase = "ready"
      Deferred.doneUnsafe(
        record.portReady,
        Effect.succeed(attachment.channel.port1),
      )
      return
    }
    if (attachment.portPhase !== "ready") return
    const frame = Schema.decodeUnknownExit(PresentationCellChannelFrameSchema, {
      onExcessProperty: "error",
    })(event.data)
    if (Exit.isSuccess(frame)) {
      if (!Queue.offerUnsafe(record.guestFrames, frame.value)) {
        terminalizePhysicalOccurrence(
          record,
          new Error("Presentation Cell physical frame queue is full."),
        )
      }
      return
    }
    const action = Schema.decodeUnknownExit(PresentationActionEnvelopeSchema, {
      onExcessProperty: "error",
    })(event.data)
    if (Exit.isSuccess(action)) {
      if (!Queue.offerUnsafe(record.guestActions, action.value)) {
        terminalizePhysicalOccurrence(
          record,
          new Error("Presentation Cell physical Action queue is full."),
        )
      }
      return
    }
    terminalizePhysicalOccurrence(
      record,
      new Error("Presentation Cell guest emitted an invalid physical value."),
    )
  }
  channel.port1.start()
  record.attachment = attachment
  installPhysicalListeners(record, attachment)
  container.append(iframe)
  updatePhysicalState(attachment, "mounted")
  return attachment
}

const handleAttachmentEvent = (
  record: PresentationCellOccurrenceRecord,
  event: AttachmentEvent,
) =>
  Effect.sync(() => {
    if (event.kind === "detach") {
      const attachment = record.attachment
      if (attachment?.container === event.container) {
        removePhysicalListeners(attachment)
        updatePhysicalState(attachment, "detached")
      }
      return
    }
    if (!record.acceptingAttachments || record.phase !== "open") return
    const attachment = record.attachment
    if (attachment === undefined) {
      createPhysicalAttachment(record, event.container)
      return
    }
    if (attachment.container !== event.container) {
      event.container.append(attachment.iframe)
      attachment.container = event.container
    }
    if (attachment.listeners.length === 0) {
      installPhysicalListeners(record, attachment)
    }
    updatePhysicalState(attachment, "mounted")
  })

const settleOccurrenceFromDriver = (
  record: PresentationCellOccurrenceRecord,
  driverExit: Exit.Exit<void, PresentationCellDriverFailure>,
): Effect.Effect<void> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      record.phase = "closing"
      record.acceptingAttachments = false
      const physicalExit = yield* Effect.exit(closePhysicalAttachment(record))
      const attachmentQueueExit = yield* Effect.exit(
        Queue.shutdown(record.attachmentEvents),
      )
      const frameQueueExit = yield* Effect.exit(
        Queue.shutdown(record.guestFrames),
      )
      const actionQueueExit = yield* Effect.exit(
        Queue.shutdown(record.guestActions),
      )
      const attachmentWorkerExit =
        record.attachmentWorker === undefined
          ? Exit.void
          : yield* Fiber.interrupt(record.attachmentWorker).pipe(
              Effect.andThen(Fiber.await(record.attachmentWorker)),
            )
      const causes = [
        ...(Exit.isFailure(driverExit) &&
        !Cause.hasInterruptsOnly(driverExit.cause)
          ? [driverExit.cause]
          : []),
        ...retainedCauses(physicalExit),
        ...retainedCauses(attachmentQueueExit),
        ...retainedCauses(frameQueueExit),
        ...retainedCauses(actionQueueExit),
        ...retainedCauses(attachmentWorkerExit),
      ]
      record.attachmentWorker = undefined
      record.driverFiber = undefined
      record.driverSupervisor = undefined
      record.phase = "closed"
      const combined = combineCauses(causes)
      yield* Deferred.done(
        record.closeSettlement,
        combined === undefined ? Exit.void : Exit.failCause(combined),
      )
    }),
  )

const closeOccurrence = (
  occurrence: OuterClientPresentationCellOccurrence,
): Effect.Effect<void, PresentationCellDriverFailure> =>
  Effect.suspend(() => {
    const record = occurrenceRecords.get(occurrence)
    if (record === undefined) {
      return Effect.die(
        new TypeError("Presentation Cell occurrence is not genuine."),
      )
    }
    if (record.phase !== "open") return Deferred.await(record.closeSettlement)
    record.phase = "closing"
    record.acceptingAttachments = false
    signalPhysicalTerminal(record)
    return Effect.uninterruptible(Deferred.await(record.closeSettlement))
  })

const requireHostRecord = (host: OuterClientPresentationCellHost) => {
  const record = hostRecords.get(host)
  if (record === undefined) {
    throw new TypeError("Presentation Cell Host is not genuine.")
  }
  return record
}

export const makeOuterClientPresentationCellHost = Effect.gen(function* () {
  const permit = yield* Semaphore.make(1)
  const scope = yield* Scope.make("sequential")
  const closeSettlement = yield* Deferred.make<
    void,
    PresentationCellDriverFailure
  >()
  const identity = yield* makePhysicalIdentity
  const record: PresentationCellHostRecord = {
    phase: "open",
    permit,
    scope,
    closeSettlement,
    identity,
    current: undefined,
    occurrences: new Set(),
  }
  const host = OuterClientPresentationCellHost.make(record)
  yield* Effect.addFinalizer(() =>
    closeOuterClientPresentationCellHost(host).pipe(Effect.orDie),
  )
  return host
})

export const inspectOuterClientPresentationCellHostIdentity = (
  host: OuterClientPresentationCellHost,
) => Effect.sync(() => requireHostRecord(host).identity)

export const replaceOuterClientPresentationCell = (
  host: OuterClientPresentationCellHost,
  input: PresentationCellDriverInput & {
    readonly producer: OuterClientPresentationCellProducer
  },
): Effect.Effect<
  OuterClientPresentationCellOccurrence,
  PresentationCellDriverFailure,
  Crypto.Crypto
> => {
  const hostRecord = requireHostRecord(host)
  return hostRecord.permit.withPermit(
    Effect.gen(function* () {
      if (hostRecord.phase !== "open") {
        return yield* Effect.die(new Error("Presentation Cell Host is closed."))
      }
      if (hostRecord.current !== undefined) {
        const predecessor = hostRecord.current
        const predecessorExit = yield* Effect.exit(closeOccurrence(predecessor))
        hostRecord.occurrences.delete(predecessor)
        hostRecord.current = undefined
        if (Exit.isFailure(predecessorExit)) {
          return yield* Effect.failCause(predecessorExit.cause)
        }
      }
      const capacity =
        input.effectivePolicy.hostEnforced.maximumBufferedMessages
      const guestFrames =
        yield* Queue.bounded<PresentationCellChannelFrame>(capacity)
      const guestActions =
        yield* Queue.bounded<PresentationActionEnvelope>(capacity)
      const attachmentEvents = yield* Queue.bounded<AttachmentEvent>(8)
      const physicalTerminal = yield* Deferred.make<void>()
      const portReady = yield* Deferred.make<MessagePort>()
      const closeSettlement = yield* Deferred.make<
        void,
        PresentationCellDriverFailure
      >()
      const occurrenceRecord: PresentationCellOccurrenceRecord = {
        phase: "open",
        acceptingAttachments: true,
        input,
        producer: input.producer,
        guestFrames,
        guestActions,
        attachmentEvents,
        physicalTerminal,
        portReady,
        closeSettlement,
        physicalTerminalState: "pending",
        attachment: undefined,
        driverFiber: undefined,
        driverSupervisor: undefined,
        attachmentWorker: undefined,
      }
      const occurrence =
        OuterClientPresentationCellOccurrence.make(occurrenceRecord)
      const binding = PresentationCellDriverHostBinding.make({
        frameIngress: {
          install: input.producer.frameIngress.install,
          take: Queue.take(guestFrames),
          publish: input.producer.frameIngress.publish,
        },
        frameEgress: {
          take: input.producer.frameEgress.take,
          publish: (frame) =>
            Effect.gen(function* () {
              if (
                frame.direction === "host_to_cell" &&
                frame.payload.kind === "bundle"
              ) {
                const bytes = decodeBase64(frame.payload.bytesBase64)
                const fingerprint = yield* contentFingerprint(bytes).pipe(
                  Effect.orDie,
                )
                if (
                  fingerprint !==
                    input.preparedContribution.webBundle.contentFingerprint ||
                  frame.payload.bundleFingerprint !==
                    input.preparedContribution.webBundle.memberFingerprint ||
                  input.preparedContribution.webBundle.memberFingerprint !==
                    input.principal.webBundleFingerprint ||
                  bytes.byteLength >
                    input.effectivePolicy.hostEnforced.maximumBundleBytes ||
                  input.effectivePolicy.cspFingerprint !==
                    hostRecord.identity.cspFingerprint ||
                  input.effectivePolicy.permissionsPolicyFingerprint !==
                    hostRecord.identity.permissionsPolicyFingerprint ||
                  input.principal.hostWrapperRuntimeFingerprint !==
                    hostRecord.identity.wrapperRuntimeFingerprint ||
                  input.principal.shellAdapterFingerprint !==
                    hostRecord.identity.shellAdapterFingerprint ||
                  input.principal.platformSecurityAdapterFingerprint !==
                    hostRecord.identity.platformSecurityAdapterFingerprint ||
                  input.principal.securityProfileFingerprint !==
                    hostRecord.identity.securityProfileFingerprint
                ) {
                  return yield* Effect.die(
                    new Error(
                      "Presentation Cell physical bundle or security identity was refused.",
                    ),
                  )
                }
              }
              const port = yield* Deferred.await(portReady)
              yield* Effect.sync(() => port.postMessage(frame))
              return yield* Effect.void
            }),
        },
        actionEnvelopeIngress: {
          install: input.producer.actionEnvelopeIngress.install,
          take: Queue.take(guestActions),
          decodeInput: input.producer.actionEnvelopeIngress.decodeInput,
          publish: input.producer.actionEnvelopeIngress.publish,
        },
        terminal: {
          await: Deferred.await(physicalTerminal),
          release: closePhysicalAttachment(occurrenceRecord),
        },
      })
      const attachmentWorker = yield* Effect.forkIn(
        Effect.forever(
          Queue.take(attachmentEvents).pipe(
            Effect.flatMap((event) =>
              handleAttachmentEvent(occurrenceRecord, event),
            ),
          ),
        ),
        hostRecord.scope,
      )
      occurrenceRecord.attachmentWorker = attachmentWorker
      hostRecord.current = occurrence
      hostRecord.occurrences.add(occurrence)
      const driverFiber = yield* Effect.forkIn(
        Effect.scoped(
          drivePresentationCell({
            binding,
            preparedContribution: input.preparedContribution,
            planEntry: input.planEntry,
            effectivePolicy: input.effectivePolicy,
            principal: input.principal,
            lease: input.lease,
            actionManifest: input.actionManifest,
          }),
        ),
        hostRecord.scope,
      )
      occurrenceRecord.driverFiber = driverFiber
      occurrenceRecord.driverSupervisor = yield* Effect.forkIn(
        Effect.race(
          Fiber.await(driverFiber).pipe(
            Effect.map((driverExit) => ({
              kind: "driver" as const,
              driverExit,
            })),
          ),
          Effect.exit(Deferred.await(physicalTerminal)).pipe(
            Effect.map((physicalExit) => ({
              kind: "physical" as const,
              physicalExit,
            })),
          ),
        ).pipe(
          Effect.flatMap((first) =>
            Effect.gen(function* () {
              if (first.kind === "driver") {
                return yield* settleOccurrenceFromDriver(
                  occurrenceRecord,
                  first.driverExit,
                )
              }
              if (
                Exit.isFailure(first.physicalExit) ||
                occurrenceRecord.attachment?.portPhase !== "ready"
              ) {
                yield* Fiber.interrupt(driverFiber)
              }
              const driverExit = yield* Fiber.await(driverFiber)
              return yield* settleOccurrenceFromDriver(
                occurrenceRecord,
                Exit.isFailure(first.physicalExit)
                  ? physicalFailureFirst(first.physicalExit.cause, driverExit)
                  : driverExit,
              )
            }),
          ),
        ),
        hostRecord.scope,
      )
      return occurrence
    }),
  )
}

export const attachOuterClientPresentationCell = (
  host: OuterClientPresentationCellHost,
  occurrence: OuterClientPresentationCellOccurrence,
  container: HTMLElement | null,
) => {
  const hostRecord = requireHostRecord(host)
  const record = occurrenceRecords.get(occurrence)
  if (
    record === undefined ||
    hostRecord.current !== occurrence ||
    record.phase !== "open" ||
    !record.acceptingAttachments
  ) {
    return
  }
  if (container === null) {
    const currentContainer = record.attachment?.container
    if (currentContainer !== undefined) {
      if (
        !Queue.offerUnsafe(record.attachmentEvents, {
          kind: "detach",
          container: currentContainer,
        })
      ) {
        terminalizePhysicalOccurrence(
          record,
          new Error("Presentation Cell attachment queue is full."),
        )
      }
    }
    return
  }
  if (
    !Queue.offerUnsafe(record.attachmentEvents, { kind: "attach", container })
  ) {
    terminalizePhysicalOccurrence(
      record,
      new Error("Presentation Cell attachment queue is full."),
    )
  }
}

export const releaseOuterClientPresentationCell = (
  host: OuterClientPresentationCellHost,
  occurrence: OuterClientPresentationCellOccurrence,
): Effect.Effect<void, PresentationCellDriverFailure> => {
  const hostRecord = requireHostRecord(host)
  return hostRecord.permit.withPermit(
    Effect.gen(function* () {
      if (!hostRecord.occurrences.has(occurrence)) {
        return yield* Effect.die(
          new TypeError("Presentation Cell occurrence is foreign or released."),
        )
      }
      const closeExit = yield* Effect.exit(closeOccurrence(occurrence))
      hostRecord.occurrences.delete(occurrence)
      if (hostRecord.current === occurrence) hostRecord.current = undefined
      if (Exit.isFailure(closeExit)) {
        return yield* Effect.failCause(closeExit.cause)
      }
      return yield* Effect.void
    }),
  )
}

export const closeOuterClientPresentationCellHost = (
  host: OuterClientPresentationCellHost,
): Effect.Effect<void, PresentationCellDriverFailure> => {
  const record = requireHostRecord(host)
  return record.permit.withPermit(
    Effect.gen(function* () {
      if (record.phase !== "open") {
        return yield* Deferred.await(record.closeSettlement)
      }
      record.phase = "closing"
      const exits = []
      for (const occurrence of record.occurrences) {
        exits.push(yield* Effect.exit(closeOccurrence(occurrence)))
      }
      record.occurrences.clear()
      record.current = undefined
      const scopeExit = yield* Effect.exit(Scope.close(record.scope, Exit.void))
      const causes = [
        ...exits.flatMap((exit) => (Exit.isFailure(exit) ? [exit.cause] : [])),
        ...retainedCauses(scopeExit),
      ]
      const combined = combineCauses(causes)
      record.phase = "closed"
      const settlement =
        combined === undefined ? Exit.void : Exit.failCause(combined)
      yield* Deferred.done(record.closeSettlement, settlement)
      if (Exit.isFailure(settlement)) {
        return yield* Effect.failCause(settlement.cause)
      }
      return yield* Effect.void
    }),
  )
}

export const inspectOuterClientPresentationCellHost = (
  host: OuterClientPresentationCellHost,
): Effect.Effect<OuterClientPresentationCellHostCensus> =>
  Effect.sync(() => {
    const record = requireHostRecord(host)
    const occurrences = Array.from(record.occurrences).flatMap((occurrence) => {
      const occurrenceRecord = occurrenceRecords.get(occurrence)
      return occurrenceRecord === undefined ? [] : [occurrenceRecord]
    })
    return Object.freeze({
      phase: record.phase === "open" ? "open" : "closed",
      activeOccurrences: occurrences.filter(
        (occurrence) => occurrence.phase !== "closed",
      ).length,
      listeners: occurrences.reduce(
        (count, occurrence) =>
          count + (occurrence.attachment?.listeners.length ?? 0),
        0,
      ),
      queues:
        occurrences.filter((occurrence) => occurrence.phase !== "closed")
          .length * 3,
      workers: occurrences.reduce(
        (count, occurrence) =>
          count +
          (occurrence.driverFiber === undefined ? 0 : 1) +
          (occurrence.driverSupervisor === undefined ? 0 : 1) +
          (occurrence.attachmentWorker === undefined ? 0 : 1),
        0,
      ),
      frames: occurrences.filter(
        (occurrence) => occurrence.attachment?.iframe.isConnected === true,
      ).length,
    })
  })

export const describeOuterClientPresentationCellHost = (
  host: OuterClientPresentationCellHost,
) =>
  Effect.map(inspectOuterClientPresentationCellHost(host), (census) =>
    canonicalPresentationJson(census),
  )
