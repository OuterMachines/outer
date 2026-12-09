import { Result, Schema } from "effect"
import {
  OUTER_ADDRESS_PREFIX,
  type OuterAddress,
  type OuterAddressError,
  type OuterContentAddress,
  type OuterIdentity,
  OuterIdentitySchema,
  type OuterName,
  OuterNameSchema,
  type OuterPinnedRef,
  type OuterResourceSegment,
  outerAddressError,
  outerResourceRefFromSegments,
  formatOuterAddress,
  formatOuterPinnedRef,
  parseOuterAddress,
} from "./addresses.js"

/**
 * Internal reference vocabulary adoption (target architecture §17, T1402).
 *
 * The system's existing IDs — user identities, space slugs, thread IDs,
 * lane runs, callable names, evidence content addresses,
 * workspace file paths — gain address renderings here: every renderer takes
 * the raw (unbranded) IDs a store already holds and produces the canonical
 * `outer://` wire form, and every acceptor narrows a wire address back to
 * the typed internal ref it names. New reference-shaped fields use these
 * (or {@link OuterAddressSchema} directly), never bare slugs or ad-hoc ID
 * pairs — `address-lint.test.ts` enforces that rule over the gate
 * contracts.
 *
 * All failures are structured {@link OuterAddressError}s with the same code
 * vocabulary the parser uses.
 */

/** The origin every internal rendering is anchored on (§17): the space. */
export interface OuterAddressOrigin {
  /** The owning identity handle (raw; validated on render). */
  readonly identity: string
  /** The space name/slug (raw; validated on render). */
  readonly space: string
}

const decodeIdentity = Schema.decodeUnknownResult(OuterIdentitySchema)
const decodeName = Schema.decodeUnknownResult(OuterNameSchema)

/**
 * Renders raw resource path segments under an origin into a canonical typed
 * address. Each part is validated separately, so a malformed identity can
 * never silently shift into the space/resource position.
 */
export function renderOuterAddress(
  origin: OuterAddressOrigin,
  segments: ReadonlyArray<string>,
): Result.Result<OuterAddress, OuterAddressError> {
  const candidate = `${OUTER_ADDRESS_PREFIX}${[
    origin.identity,
    origin.space,
    ...segments,
  ].join("/")}`
  const identity = decodeIdentity(origin.identity)
  if (Result.isFailure(identity)) {
    return Result.fail(
      outerAddressError(
        "invalid_identity",
        `Invalid identity segment "${origin.identity}".`,
        candidate,
        origin.identity,
      ),
    )
  }
  const space = decodeName(origin.space)
  if (Result.isFailure(space)) {
    return Result.fail(
      outerAddressError(
        "invalid_space",
        `Invalid space name "${origin.space}".`,
        candidate,
        origin.space,
      ),
    )
  }
  return Result.map(
    outerResourceRefFromSegments(segments, candidate),
    (resource) =>
      formatOuterAddress({
        identity: identity.success,
        space: space.success,
        resource,
      }),
  )
}

/** Renders the space itself: `outer://<identity>/<space>`. */
export function outerSpaceAddress(
  origin: OuterAddressOrigin,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, [])
}

/** Renders a Task item: `.../task/<taskId>`. */
export function outerTaskAddress(
  origin: OuterAddressOrigin,
  taskId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["task", taskId])
}

/** Renders a Task Attempt: `.../task/<taskId>/attempts/<id>`. */
export function outerTaskAttemptAddress(
  origin: OuterAddressOrigin,
  taskId: string,
  attemptId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["task", taskId, "attempts", attemptId])
}

/** Renders Task-scoped evidence: `.../task/<taskId>/evidence/<id>`. */
export function outerTaskEvidenceItemAddress(
  origin: OuterAddressOrigin,
  taskId: string,
  evidenceId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["task", taskId, "evidence", evidenceId])
}

/** Renders a Task artifact: `.../task/<taskId>/artifacts/<content digest>`. */
export function outerTaskArtifactAddress(
  origin: OuterAddressOrigin,
  taskId: string,
  contentAddress: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, [
    "task",
    taskId,
    "artifacts",
    contentAddress,
  ])
}

/** Renders a Task receipt: `.../task/<taskId>/receipts/<id>`. */
export function outerTaskReceiptAddress(
  origin: OuterAddressOrigin,
  taskId: string,
  receiptId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["task", taskId, "receipts", receiptId])
}

/** Renders a Task evidence link: `.../task/<taskId>/links/<id>`. */
export function outerTaskLinkAddress(
  origin: OuterAddressOrigin,
  taskId: string,
  linkId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["task", taskId, "links", linkId])
}

/** Renders a root Task conversation thread: `.../threads/<threadId>`. */
export function outerThreadAddress(
  origin: OuterAddressOrigin,
  threadId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["threads", threadId])
}

/** Renders a lane: `.../lanes/<laneKind>`. */
export function outerLaneAddress(
  origin: OuterAddressOrigin,
  laneKind: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["lanes", laneKind])
}

/** Renders a lane run and its receipts: `.../lanes/<laneKind>/<runId>`. */
export function outerLaneRunAddress(
  origin: OuterAddressOrigin,
  laneKind: string,
  laneRunId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["lanes", laneKind, laneRunId])
}

/** Renders an invokable intent: `.../callables/<name>`. */
export function outerCallableAddress(
  origin: OuterAddressOrigin,
  name: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["callables", name])
}

/** Renders provider code: `.../provider-code/<providerId>`. */
export function outerProviderCodeAddress(
  origin: OuterAddressOrigin,
  providerId: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["provider-code", providerId])
}

/** Renders an evidence item: `.../evidence/<contentAddress>`. */
export function outerEvidenceAddress(
  origin: OuterAddressOrigin,
  contentAddress: string,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["evidence", contentAddress])
}

/** Renders a workspace file: `.../files/<path...>`. */
export function outerFileAddress(
  origin: OuterAddressOrigin,
  path: ReadonlyArray<string>,
): Result.Result<OuterAddress, OuterAddressError> {
  return renderOuterAddress(origin, ["files", ...path])
}

/** The typed origin recovered from an accepted address. */
export interface OuterSpaceRef {
  readonly identity: OuterIdentity
  readonly space: OuterName
}

export interface OuterTaskRef extends OuterSpaceRef {
  readonly taskId: OuterResourceSegment
}

export interface OuterAttemptRef extends OuterTaskRef {
  readonly attemptId: OuterResourceSegment
}

export interface OuterTaskEvidenceItemRef extends OuterTaskRef {
  readonly evidenceId: OuterResourceSegment
}

export interface OuterArtifactRef extends OuterTaskRef {
  readonly contentAddress: OuterResourceSegment
}

export interface OuterReceiptRef extends OuterTaskRef {
  readonly receiptId: OuterResourceSegment
}

export interface OuterThreadRef extends OuterSpaceRef {
  readonly threadId: OuterResourceSegment
}

export interface OuterLaneRunRef extends OuterSpaceRef {
  readonly laneKind: OuterResourceSegment
  readonly runId: OuterResourceSegment
}

export interface OuterCallableRef extends OuterSpaceRef {
  readonly name: OuterName
}

export interface OuterEvidenceRef extends OuterSpaceRef {
  readonly contentAddress: OuterContentAddress
}

export interface OuterFileRef extends OuterSpaceRef {
  readonly path: ReadonlyArray<OuterResourceSegment>
}

function wrongKind(
  expected: string,
  actual: string,
  input: string,
): OuterAddressError {
  return outerAddressError(
    "invalid_resource",
    `Expected a ${expected} address; this address names "${actual}".`,
    input,
  )
}

/** Accepts a space address, recovering the origin it names. */
export function outerSpaceRefFromAddress(
  input: string,
): Result.Result<OuterSpaceRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "space"
      ? Result.succeed({ identity: value.identity, space: value.space })
      : Result.fail(wrongKind("space", value.resource.kind, input)),
  )
}

/** Accepts a Task address, recovering the Task item it names. */
export function outerTaskRefFromAddress(
  input: string,
): Result.Result<OuterTaskRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "task"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          taskId: value.resource.taskId,
        })
      : Result.fail(wrongKind("task", value.resource.kind, input)),
  )
}

/** Accepts a Task Attempt address, recovering the Attempt it names. */
export function outerAttemptRefFromAddress(
  input: string,
): Result.Result<OuterAttemptRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "attempt"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          taskId: value.resource.taskId,
          attemptId: value.resource.attemptId,
        })
      : Result.fail(wrongKind("attempt", value.resource.kind, input)),
  )
}

/** Accepts a Task evidence address, recovering the evidence item it names. */
export function outerTaskEvidenceItemRefFromAddress(
  input: string,
): Result.Result<OuterTaskEvidenceItemRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "task_evidence"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          taskId: value.resource.taskId,
          evidenceId: value.resource.evidenceId,
        })
      : Result.fail(wrongKind("work evidence", value.resource.kind, input)),
  )
}

/** Accepts a Task artifact address, recovering the artifact it names. */
export function outerArtifactRefFromAddress(
  input: string,
): Result.Result<OuterArtifactRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "artifact"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          taskId: value.resource.taskId,
          contentAddress: value.resource.contentAddress,
        })
      : Result.fail(wrongKind("artifact", value.resource.kind, input)),
  )
}

/** Accepts a Task receipt address, recovering the receipt it names. */
export function outerReceiptRefFromAddress(
  input: string,
): Result.Result<OuterReceiptRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "receipt"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          taskId: value.resource.taskId,
          receiptId: value.resource.receiptId,
        })
      : Result.fail(wrongKind("receipt", value.resource.kind, input)),
  )
}

/** Accepts a threads address, recovering the root Task conversation thread it names. */
export function outerThreadRefFromAddress(
  input: string,
): Result.Result<OuterThreadRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "threads"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          threadId: value.resource.threadId,
        })
      : Result.fail(wrongKind("threads", value.resource.kind, input)),
  )
}

/** Accepts a lane-run address, recovering the lane run it names. */
export function outerLaneRunRefFromAddress(
  input: string,
): Result.Result<OuterLaneRunRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) => {
    if (value.resource.kind !== "lanes") {
      return Result.fail(wrongKind("lane-run", value.resource.kind, input))
    }
    const runId = value.resource.runId
    if (runId === undefined) {
      return Result.fail(
        outerAddressError(
          "invalid_resource",
          "Expected a lane-run address (lanes/<laneKind>/<runId>); this address names the lane itself.",
          input,
        ),
      )
    }
    return Result.succeed({
      identity: value.identity,
      space: value.space,
      laneKind: value.resource.laneKind,
      runId,
    })
  })
}

/** Accepts a callables address, recovering the intent it names. */
export function outerCallableRefFromAddress(
  input: string,
): Result.Result<OuterCallableRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "callables"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          name: value.resource.name,
        })
      : Result.fail(wrongKind("callables", value.resource.kind, input)),
  )
}

/** Accepts an evidence address, recovering the content address it pins. */
export function outerEvidenceRefFromAddress(
  input: string,
): Result.Result<OuterEvidenceRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "evidence"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          contentAddress: value.resource.address,
        })
      : Result.fail(wrongKind("evidence", value.resource.kind, input)),
  )
}

/** Accepts a files address, recovering the workspace path it names. */
export function outerFileRefFromAddress(
  input: string,
): Result.Result<OuterFileRef, OuterAddressError> {
  return Result.flatMap(parseOuterAddress(input), (value) =>
    value.resource.kind === "files"
      ? Result.succeed({
          identity: value.identity,
          space: value.space,
          path: value.resource.path,
        })
      : Result.fail(wrongKind("files", value.resource.kind, input)),
  )
}

const decodeContentAddressForPin = Schema.decodeUnknownResult(
  Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
)

/**
 * Renders a bundle's display reference as a pinned ref
 * (`<bundleId>@<contentAddress>`, §17's name-pinned-to-fingerprint form).
 * Bundles whose fingerprints are not content addresses do not pin — that is
 * a structured error, not a fallback rendering.
 */
export function outerPinnedRefForBundle(input: {
  readonly bundleId: string
  readonly fingerprint: string
}): Result.Result<OuterPinnedRef, OuterAddressError> {
  const candidate = `${input.bundleId}@${input.fingerprint}`
  const name = decodeName(input.bundleId)
  if (Result.isFailure(name)) {
    return Result.fail(
      outerAddressError(
        "invalid_pin_name",
        `Bundle id "${input.bundleId}" is not a §17 name.`,
        candidate,
        input.bundleId,
      ),
    )
  }
  if (Result.isFailure(decodeContentAddressForPin(input.fingerprint))) {
    return Result.fail(
      outerAddressError(
        "invalid_pin_address",
        `Bundle fingerprint "${input.fingerprint}" is not a content address (sha256:<64 hex>).`,
        candidate,
        input.fingerprint,
      ),
    )
  }
  return Result.succeed(
    formatOuterPinnedRef({
      name: name.success,
      address: input.fingerprint,
    }),
  )
}
