import {
  FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_LIFETIME_MS,
  type SignedFleetAppGrant,
  type SignedFleetDeviceRequestProof,
} from "@outer/gate/contracts/fleet-authority"
import {
  DEFAULT_FLEET_CLIENT_ENTRY_POLICY,
  projectEffectiveFleetEntryPolicy,
  type FleetClientEntryPolicy,
} from "@outer/gate/contracts/fleet-entry-policy"
import type { FleetSessionExchangeResponse } from "@outer/gate/contracts/fleet-session-exchange"
import { isLoopbackHttpEndpoint } from "@outer/gate/contracts/gateway-connectivity"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { SignedFleetRoster } from "@outer/gate/contracts/fleet-roster"
import { webCryptoPayloadSha256 } from "@outer/gate/gateway-registry-crypto"
import { OuterGatewayResponseError } from "#internal.js"
import {
  canonicalJsonBytes,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import { Data, Effect, Ref, Schema, Semaphore } from "effect"

export const FLEET_INTAKE_PATH = "/gateway/v1/apps/intake"

export const FleetEndpointPrincipalKindSchema = Schema.Literals([
  "fleet_device",
  "managed_workload",
])
export type FleetEndpointPrincipalKind = Schema.Schema.Type<
  typeof FleetEndpointPrincipalKindSchema
>

export const FleetEndpointOperationClassSchema = Schema.Literals([
  "unaddressed_intent",
  "read",
  "seat_mutation",
  "session_exchange",
])
export type FleetEndpointOperationClass = Schema.Schema.Type<
  typeof FleetEndpointOperationClassSchema
>

export type FleetEndpointPrincipal =
  | { readonly kind: "fleet_device" }
  | {
      readonly kind: "managed_workload"
      readonly issuerComputer: ComputerIdentityRef
    }

export type FleetEndpointResolveInput = {
  readonly principal: FleetEndpointPrincipal
  readonly operationClass: FleetEndpointOperationClass
  readonly effectOnce: boolean
  readonly requiredEntryComputer?: ComputerIdentityRef
}

export type FleetEndpointContact = {
  readonly computer: ComputerIdentityRef
  readonly origin: string
}

export type FleetEndpointResolution = {
  readonly contact: FleetEndpointContact
  readonly fallbackAllowed: boolean
  readonly fallbackContacts: ReadonlyArray<FleetEndpointContact>
  readonly sessionBinding: "computer_local" | "issuer_computer"
}

export type FleetEndpointResolver = (
  input: FleetEndpointResolveInput,
) => Effect.Effect<FleetEndpointResolution, FleetEndpointResolutionError>

export class FleetEndpointResolutionError extends Data.TaggedError(
  "FleetEndpointResolutionError",
)<{
  readonly code:
    | "managed_workload_cannot_select_fleet_origin"
    | "no_available_entry"
    | "pinned_entry_unavailable"
    | "required_entry_unavailable"
    | "unknown_origin"
  readonly retryable: boolean
}> {}

export const FleetTransportFailureClassSchema = Schema.Literals([
  "transport_failure",
  "definitive",
  "ambiguous",
  "cancelled",
  "timeout",
])
export type FleetTransportFailureClass = Schema.Schema.Type<
  typeof FleetTransportFailureClassSchema
>

export const FleetTransportOutcomeSchema = Schema.Struct({
  failureClass: FleetTransportFailureClassSchema,
  retryPermitted: Schema.Boolean,
  originFallbackPermitted: Schema.Boolean,
  status: Schema.optional(Schema.Number),
  discriminator: Schema.optional(Schema.String),
})
export type FleetTransportOutcome = Schema.Schema.Type<
  typeof FleetTransportOutcomeSchema
>

/**
 * Explicit fleet transport failure. `status` and `code` mirror the classified
 * outcome so record-based classifiers (companion-client and other paired
 * consumers that read a top-level HTTP status) keep working unchanged.
 */
type OuterFleetTransportErrorFields = {
  message: string
  outcome: FleetTransportOutcome
  status?: number
  code?: string
  cause?: unknown
}

export class OuterFleetTransportError extends Data.TaggedError(
  "OuterFleetTransportError",
)<Readonly<OuterFleetTransportErrorFields>> {}

export function makeFleetTransportError(input: {
  readonly message: string
  readonly outcome: FleetTransportOutcome
  readonly cause?: unknown
}): OuterFleetTransportError {
  const fields: OuterFleetTransportErrorFields = {
    message: input.message,
    outcome: input.outcome,
  }
  if (input.outcome.status !== undefined) fields.status = input.outcome.status
  if (input.outcome.discriminator !== undefined)
    fields.code = input.outcome.discriminator
  if (input.cause !== undefined) fields.cause = input.cause
  return new OuterFleetTransportError(fields)
}

/** The caller's device signer refused or failed to sign a proof. */
export class OuterDeviceSignerFailure extends Data.TaggedError(
  "OuterDeviceSignerFailure",
)<{
  readonly cause: Error
}> {}

/**
 * A device proof or session-exchange proof could not be built. Signer
 * failures are definitive at every origin (the signer is the device's, not
 * the origin's); a malformed grant or proof payload is likewise definitive.
 */
export function classifyFleetDeviceProofFailure(
  cause: unknown,
): OuterFleetTransportError {
  if (cause instanceof OuterFleetTransportError) return cause
  const signer = cause instanceof OuterDeviceSignerFailure
  return makeFleetTransportError({
    message: signer
      ? `The device proof signer failed: ${cause.cause.message}`
      : cause instanceof Error
        ? `The device proof could not be built: ${cause.message}`
        : "The device proof could not be built.",
    outcome: {
      failureClass: "definitive",
      retryPermitted: false,
      originFallbackPermitted: false,
      discriminator: signer ? "device_signer_failed" : "device_proof_invalid",
    },
    cause: signer ? cause.cause : cause,
  })
}

const staleComputerSessionDiscriminators = new Set([
  "expired",
  "revoked",
  "unauthorized",
])

/** A definitive refusal that means the computer-local session itself is no longer
 * honored at that computer, so the cached session must be dropped and exchanged
 * once more before the outcome is surfaced. */
export function fleetOutcomeRejectsComputerSession(
  outcome: FleetTransportOutcome,
): boolean {
  return (
    outcome.failureClass === "definitive" &&
    (outcome.status === 401 ||
      (outcome.discriminator !== undefined &&
        staleComputerSessionDiscriminators.has(outcome.discriminator)))
  )
}

const definitiveHttpStatuses = new Set([
  400, 401, 403, 404, 409, 410, 413, 415, 422, 451,
])
const definitiveDiscriminators = new Set([
  "authority_refused",
  "canceled",
  "cancelled",
  "conflict",
  "digest_mismatch",
  "direct_only",
  "expired",
  "identity_conflict",
  "invalid_request",
  "payload_too_large",
  "revoked",
  "schema",
  "scope_denied",
  "space_denied",
  "unauthorized",
  "wrong_custodian",
])
const pointerDiscriminators = new Set(["stale_authority", "stale_pointer"])

function sameComputer(
  left: ComputerIdentityRef,
  right: ComputerIdentityRef,
): boolean {
  return left.computerId === right.computerId
}

function contactFor(
  computers: ReadonlyArray<FleetEndpointContact>,
  computer: ComputerIdentityRef,
): FleetEndpointContact | undefined {
  return computers.find((contact) => sameComputer(contact.computer, computer))
}

function failResolution(
  code: FleetEndpointResolutionError["code"],
  retryable: boolean,
): Effect.Effect<never, FleetEndpointResolutionError> {
  return Effect.fail(new FleetEndpointResolutionError({ code, retryable }))
}

export function makeManagedWorkloadEndpointResolver(input: {
  readonly issuerComputer: ComputerIdentityRef
  readonly origin: string
}): FleetEndpointResolver {
  return (request) => {
    if (
      request.principal.kind !== "managed_workload" ||
      !sameComputer(request.principal.issuerComputer, input.issuerComputer)
    )
      return failResolution(
        "managed_workload_cannot_select_fleet_origin",
        false,
      )
    if (
      request.requiredEntryComputer &&
      !sameComputer(request.requiredEntryComputer, input.issuerComputer)
    )
      return failResolution("required_entry_unavailable", false)
    return Effect.succeed({
      contact: { computer: input.issuerComputer, origin: input.origin },
      fallbackAllowed: false,
      fallbackContacts: [],
      sessionBinding: "issuer_computer",
    })
  }
}

function rosterContactOrigin(
  descriptor: SignedFleetRoster["payload"]["computers"][number],
  pairedEntry: FleetEndpointContact | undefined,
) {
  return pairedEntry !== undefined &&
    sameComputer(descriptor.computer, pairedEntry.computer) &&
    isLoopbackHttpEndpoint(new URL(descriptor.gatewayOrigin.origin)) &&
    URL.canParse(pairedEntry.origin)
    ? new URL(pairedEntry.origin).origin
    : descriptor.gatewayOrigin.origin
}

export function makeFleetRosterEndpointResolver(input: {
  readonly roster: SignedFleetRoster
  readonly clientPolicy?: FleetClientEntryPolicy
  readonly authoringAuthorityComputer: ComputerIdentityRef
  readonly pairedEntry?: FleetEndpointContact
}): FleetEndpointResolver {
  const contacts = input.roster.payload.computers.map((descriptor) => ({
    computer: descriptor.computer,
    origin: rosterContactOrigin(descriptor, input.pairedEntry),
  }))
  const clientPolicy = input.clientPolicy ?? DEFAULT_FLEET_CLIENT_ENTRY_POLICY
  return (request) =>
    Effect.gen(function* () {
      if (request.principal.kind === "managed_workload") {
        return yield* failResolution(
          "managed_workload_cannot_select_fleet_origin",
          false,
        )
      }
      const effective = projectEffectiveFleetEntryPolicy({
        clientPreference: clientPolicy,
        authoringAuthorityComputer: input.authoringAuthorityComputer,
        candidateEntryComputers: contacts.map((contact) => contact.computer),
      })
      if (
        effective.selectedEntryComputer === null ||
        effective.refusal !== null
      ) {
        const refusal = effective.refusal
        return yield* failResolution(
          refusal?.reason ?? "no_available_entry",
          refusal?.retryable ?? true,
        )
      }
      if (request.requiredEntryComputer !== undefined) {
        const required = request.requiredEntryComputer
        const requiredContact = contactFor(contacts, required)
        if (
          requiredContact === undefined ||
          !effective.allowedEntryComputers.some((computer) =>
            sameComputer(computer, required),
          )
        )
          return yield* failResolution("required_entry_unavailable", false)
        return {
          contact: requiredContact,
          fallbackAllowed: false,
          fallbackContacts: [],
          sessionBinding: "computer_local" as const,
        }
      }
      const authoringContact = contactFor(
        contacts,
        input.authoringAuthorityComputer,
      )
      const preferAuthoring =
        request.operationClass === "unaddressed_intent" &&
        clientPolicy.kind !== "pin" &&
        authoringContact !== undefined &&
        effective.allowedEntryComputers.some((computer) =>
          sameComputer(computer, input.authoringAuthorityComputer),
        )
      const selectedComputer = preferAuthoring
        ? input.authoringAuthorityComputer
        : effective.selectedEntryComputer
      const selected = contactFor(contacts, selectedComputer)
      if (selected === undefined) {
        return yield* failResolution("unknown_origin", true)
      }
      const fallbackContacts = effective.fallbackAllowed
        ? effective.allowedEntryComputers.flatMap((computer) => {
            if (sameComputer(computer, selected.computer)) return []
            const contact = contactFor(contacts, computer)
            return contact === undefined ? [] : [contact]
          })
        : []
      return {
        contact: selected,
        fallbackAllowed: effective.fallbackAllowed,
        fallbackContacts,
        sessionBinding: "computer_local" as const,
      }
    })
}

export function makeFleetOrderedEndpointResolver(input: {
  readonly roster: SignedFleetRoster
  readonly entries: ReadonlyArray<FleetEndpointContact>
}): FleetEndpointResolver {
  const members = new Set(
    input.roster.payload.computers.map(
      (descriptor) => descriptor.computer.computerId,
    ),
  )
  const seen = new Set<string>()
  const contacts = input.entries.filter((entry) => {
    const computerId = entry.computer.computerId
    if (!members.has(computerId) || seen.has(computerId)) return false
    seen.add(computerId)
    return URL.canParse(entry.origin)
  })
  return (request) =>
    Effect.gen(function* () {
      if (request.principal.kind === "managed_workload")
        return yield* failResolution(
          "managed_workload_cannot_select_fleet_origin",
          false,
        )
      if (request.requiredEntryComputer !== undefined) {
        const required = contactFor(contacts, request.requiredEntryComputer)
        if (required === undefined)
          return yield* failResolution("required_entry_unavailable", false)
        return {
          contact: required,
          fallbackAllowed: false,
          fallbackContacts: [],
          sessionBinding: "computer_local" as const,
        }
      }
      const [contact, ...fallbackContacts] = contacts
      if (contact === undefined)
        return yield* failResolution("no_available_entry", true)
      return {
        contact,
        fallbackAllowed: fallbackContacts.length > 0,
        fallbackContacts,
        sessionBinding: "computer_local" as const,
      }
    })
}

const TransportCauseFieldsSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Number),
  code: Schema.optional(Schema.String),
})

function decodeCauseFields(cause: unknown) {
  const record = Object.assign(
    {},
    cause instanceof Error ? { name: cause.name } : null,
    cause,
  )
  try {
    return Schema.decodeUnknownSync(TransportCauseFieldsSchema)(record, {
      onExcessProperty: "ignore",
    })
  } catch {
    return {
      name: cause instanceof Error ? cause.name : undefined,
      status: undefined,
      code: undefined,
    }
  }
}

function transportCauseFields(cause: unknown) {
  if (cause instanceof OuterFleetTransportError) {
    return {
      name: cause.name,
      status: cause.outcome.status,
      code: cause.outcome.discriminator,
    }
  }
  if (cause instanceof OuterGatewayResponseError) {
    return {
      name: cause.name,
      status: cause.status,
      code: cause.code,
    }
  }
  return decodeCauseFields(cause)
}

export function classifyFleetTransportOutcome(input: {
  readonly cause: unknown
  readonly effectOnce: boolean
  readonly fallbackAllowed: boolean
  readonly delivered: boolean
}): FleetTransportOutcome {
  const fields = transportCauseFields(input.cause)
  const status = fields.status
  const discriminator = fields.code
  const name = fields.name
  if (name === "AbortError" || discriminator === "cancelled") {
    return {
      failureClass: "cancelled",
      retryPermitted: false,
      originFallbackPermitted: false,
      discriminator: "cancelled",
    }
  }
  if (name === "TimeoutError" || discriminator === "timeout") {
    return {
      failureClass: "timeout",
      retryPermitted: true,
      originFallbackPermitted:
        input.fallbackAllowed && (!input.delivered || input.effectOnce),
      discriminator: "timeout",
    }
  }
  if (input.delivered && status === undefined && discriminator === undefined) {
    return {
      failureClass: "definitive",
      retryPermitted: false,
      originFallbackPermitted: false,
      discriminator: "schema",
    }
  }
  if (discriminator !== undefined && pointerDiscriminators.has(discriminator)) {
    return {
      failureClass: "definitive",
      retryPermitted: true,
      originFallbackPermitted: false,
      status,
      discriminator,
    }
  }
  if (
    (discriminator !== undefined &&
      definitiveDiscriminators.has(discriminator)) ||
    (status !== undefined && definitiveHttpStatuses.has(status))
  ) {
    return {
      failureClass: "definitive",
      retryPermitted: false,
      originFallbackPermitted: false,
      status,
      discriminator,
    }
  }
  if (!input.delivered) {
    return {
      failureClass: "transport_failure",
      retryPermitted: true,
      originFallbackPermitted: input.fallbackAllowed,
      status,
      discriminator: discriminator ?? "pre_delivery",
    }
  }
  const ambiguous = {
    failureClass: "ambiguous" as const,
    retryPermitted: input.effectOnce,
    originFallbackPermitted: input.fallbackAllowed && input.effectOnce,
    status,
    discriminator: discriminator ?? "response_ambiguity",
  }
  return ambiguous
}

export function fleetCanonicalBodyDigest(body: CanonicalJsonInput) {
  return webCryptoPayloadSha256(canonicalJsonBytes(body))
}

export function fleetDeviceProofLifetime(
  issuedAt: string,
  grantExpiresAt: string,
) {
  return Effect.gen(function* () {
    if (Date.parse(grantExpiresAt) <= Date.parse(issuedAt))
      return yield* Effect.fail(
        makeFleetTransportError({
          message: "The original device grant has expired.",
          outcome: {
            failureClass: "definitive",
            retryPermitted: false,
            originFallbackPermitted: false,
            discriminator: "expired",
          },
        }),
      )
    return {
      issuedAt,
      expiresAt: new Date(
        Math.min(
          Date.parse(issuedAt) +
            FLEET_DEVICE_REQUEST_PROOF_MAXIMUM_LIFETIME_MS / 2,
          Date.parse(grantExpiresAt),
        ),
      ).toISOString(),
    }
  })
}

export type { SignedFleetDeviceRequestProof }

export const FLEET_COMPUTER_LOCAL_SESSION_RENEWAL_MARGIN_MS = 30_000

export type FleetComputerLocalSession = {
  readonly computer: ComputerIdentityRef
  readonly origin: string
  readonly token: string
  readonly sessionId: string
  readonly expiresAt: string
  readonly grantPayloadDigest: string
}

export class FleetComputerSessionExchangeError extends Data.TaggedError(
  "FleetComputerSessionExchangeError",
)<{
  readonly code: "session_substituted" | "exchange_failed"
  readonly computer: ComputerIdentityRef
  readonly cause?: Error
}> {}

export function verifyFleetComputerLocalSessionBinding(input: {
  readonly response: FleetSessionExchangeResponse
  readonly contact: FleetEndpointContact
  readonly grant: SignedFleetAppGrant
}): FleetComputerLocalSession | null {
  const session = input.response.signedSession.payload
  if (
    session.principalKind !== "fleet_device" ||
    session.transportClass !== "http" ||
    session.grantPayloadDigest !== input.grant.payloadDigest ||
    !sameComputer(session.issuerComputer, input.contact.computer)
  )
    return null
  return {
    computer: input.contact.computer,
    origin: input.contact.origin,
    token: input.response.token,
    sessionId: session.sessionId,
    expiresAt: session.expiresAt,
    grantPayloadDigest: session.grantPayloadDigest,
  }
}

export function makeFleetComputerSessionBroker(input: {
  readonly exchange: (
    contact: FleetEndpointContact,
    grant: SignedFleetAppGrant,
    signal: AbortSignal | undefined,
  ) => Effect.Effect<FleetSessionExchangeResponse, Error>
  readonly now: () => number
}) {
  return Effect.gen(function* () {
    const sessions = yield* Ref.make(
      new Map<string, FleetComputerLocalSession>(),
    )
    const fence = yield* Semaphore.make(1)
    const sessionFor = (
      contact: FleetEndpointContact,
      grant: SignedFleetAppGrant,
      signal?: AbortSignal,
    ) =>
      Effect.gen(function* () {
        const cached = (yield* Ref.get(sessions)).get(
          contact.computer.computerId,
        )
        if (
          cached !== undefined &&
          cached.grantPayloadDigest === grant.payloadDigest &&
          cached.origin === contact.origin &&
          Date.parse(cached.expiresAt) >
            input.now() + FLEET_COMPUTER_LOCAL_SESSION_RENEWAL_MARGIN_MS
        )
          return cached
        const response = yield* input.exchange(contact, grant, signal).pipe(
          Effect.mapError(
            (cause) =>
              new FleetComputerSessionExchangeError({
                code: "exchange_failed",
                computer: contact.computer,
                cause,
              }),
          ),
        )
        const session = verifyFleetComputerLocalSessionBinding({
          response,
          contact,
          grant,
        })
        if (session === null)
          return yield* Effect.fail(
            new FleetComputerSessionExchangeError({
              code: "session_substituted",
              computer: contact.computer,
            }),
          )
        yield* Ref.update(sessions, (current) =>
          new Map(current).set(contact.computer.computerId, session),
        )
        return session
      }).pipe(Semaphore.withPermit(fence))
    const invalidate = (computer: ComputerIdentityRef) =>
      Ref.update(sessions, (current) => {
        const next = new Map(current)
        next.delete(computer.computerId)
        return next
      })
    return { sessionFor, invalidate, clear: Ref.set(sessions, new Map()) }
  })
}
