import { Effect, Result, Schema, SchemaGetter, SchemaIssue } from "effect"

/**
 * Outer addresses (target architecture §17, T1401).
 *
 * The space is the addressable unit — the origin — and everything else is
 * addressed within one:
 *
 * ```text
 * outer://<identity>/<space>[/<resource>...]
 *
 * outer://jack/main                          the space — "navigate here"
 * outer://jack/main/task/<id>                a Task item (deep link)
 * outer://jack/main/task/<id>/receipts/<id>  a receipt beneath Task
 * outer://jack/main/threads/<id>             root Task conversation thread
 * outer://jack/main/callables/summarize      an invokable intent
 * outer://jack/main/evidence/<address>       a receipt / plan / transcript item
 * outer://jack/main/files/<path...>          a workspace file (grant-scoped)
 * ```
 *
 * Names and content addresses are two reference kinds, deliberately paired:
 * names are mutable and navigable, content addresses are immutable pins, and
 * `name@<contentAddress>` pins a name to an exact version.
 *
 * Identity segment scope (T1401): the identity is the human-handle form —
 * lowercase alphanumerics and interior hyphens. The handle-vs-key-anchored
 * decision is open until T1404 publishes names beyond the local gateway; the
 * handle grammar deliberately rejects `:`-prefixed forms so a key-anchored
 * variant can be introduced without ambiguity.
 *
 * The grammar is strict and canonical: exactly one spelling per address (no
 * uppercase scheme, no trailing slashes, no percent-encoding), so every
 * string that parses formats back to itself.
 */

export const OUTER_ADDRESS_SCHEME = "outer"
export const OUTER_ADDRESS_PREFIX = "outer://"

/** The handle form of the `<identity>` segment (see the header note). */
export const OuterIdentitySchema = Schema.String.check(
  Schema.isPattern(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?|ctx_[a-z2-7]{52})$/,
  ),
).pipe(Schema.brand("OuterIdentity"))
export type OuterIdentity = Schema.Schema.Type<typeof OuterIdentitySchema>

/**
 * A mutable, navigable name: space names, callable names, and the name half
 * of a pinned ref. Lowercase alphanumerics with interior `.`, `_`, `-`.
 */
export const OuterNameSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/),
).pipe(Schema.brand("OuterName"))
export type OuterName = Schema.Schema.Type<typeof OuterNameSchema>

/** An immutable content-address pin: `sha256:<64 hex>`. */
export const OuterContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
).pipe(Schema.brand("OuterContentAddress"))
export type OuterContentAddress = Schema.Schema.Type<
  typeof OuterContentAddressSchema
>

/**
 * One path segment of the resource part. The charset admits ids, content
 * addresses, and file names without percent-encoding; relative path steps
 * are rejected so `files/...` paths cannot traverse.
 */
export const OuterResourceSegmentSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9._~:@+-]+$/),
  Schema.makeFilter((value) =>
    value === "." || value === ".."
      ? "Expected a resource segment that is not a relative path step"
      : undefined,
  ),
).pipe(Schema.brand("OuterResourceSegment"))
export type OuterResourceSegment = Schema.Schema.Type<
  typeof OuterResourceSegmentSchema
>

/**
 * The reserved resource path vocabulary (§17). First-party and closed today;
 * unknown first segments classify as `extension` so the vocabulary can grow
 * without breaking existing parsers.
 */
export const OUTER_RESOURCE_KINDS = [
  "task",
  "threads",
  "lanes",
  "callables",
  "evidence",
  "files",
  "links",
  "roles",
  "provider-code",
] as const
export type OuterResourceKind = (typeof OUTER_RESOURCE_KINDS)[number]

const RETIRED_RESOURCE_KINDS: ReadonlySet<string> = new Set(["sessions"])
const RESERVED_OR_RETIRED_RESOURCE_KINDS: ReadonlySet<string> = new Set([
  ...OUTER_RESOURCE_KINDS,
  ...RETIRED_RESOURCE_KINDS,
])

export const OuterSpaceResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("space"),
})

export const OuterTaskResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: OuterResourceSegmentSchema,
})

export const OuterAttemptResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  taskId: OuterResourceSegmentSchema,
  attemptId: OuterResourceSegmentSchema,
})

export const OuterTaskEvidenceResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("task_evidence"),
  taskId: OuterResourceSegmentSchema,
  evidenceId: OuterResourceSegmentSchema,
})

export const OuterArtifactResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("artifact"),
  taskId: OuterResourceSegmentSchema,
  contentAddress: OuterResourceSegmentSchema,
})

export const OuterReceiptResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("receipt"),
  taskId: OuterResourceSegmentSchema,
  receiptId: OuterResourceSegmentSchema,
})

export const OuterTaskLinkResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("task_link"),
  taskId: OuterResourceSegmentSchema,
  linkId: OuterResourceSegmentSchema,
})

export const OuterThreadResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("threads"),
  threadId: OuterResourceSegmentSchema,
})

export const OuterLaneResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("lanes"),
  laneKind: OuterResourceSegmentSchema,
  runId: Schema.optional(OuterResourceSegmentSchema),
})

export const OuterCallableResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("callables"),
  name: OuterNameSchema,
})

export const OuterEvidenceResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("evidence"),
  address: OuterContentAddressSchema,
})

export const OuterFilesResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("files"),
  path: Schema.NonEmptyArray(OuterResourceSegmentSchema),
})

export const OuterLinkResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("links"),
  linkId: OuterResourceSegmentSchema,
})

export const OuterProviderCodeResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("provider_code"),
  providerId: OuterResourceSegmentSchema,
})

/**
 * The extensibility valve: a resource whose first segment is outside the
 * reserved vocabulary. The reserved kinds are excluded so an extension ref
 * always formats to an address that parses back as an extension ref.
 */
export const OuterExtensionResourceRefSchema = Schema.Struct({
  kind: Schema.Literal("extension"),
  segments: Schema.NonEmptyArray(OuterResourceSegmentSchema),
}).check(
  Schema.makeFilter((value) =>
    RESERVED_OR_RETIRED_RESOURCE_KINDS.has(value.segments[0])
      ? "Extension resource segments must not begin with a reserved or retired resource kind"
      : undefined,
  ),
)

export const OuterResourceRefSchema = Schema.Union([
  OuterSpaceResourceRefSchema,
  OuterTaskResourceRefSchema,
  OuterAttemptResourceRefSchema,
  OuterTaskEvidenceResourceRefSchema,
  OuterArtifactResourceRefSchema,
  OuterReceiptResourceRefSchema,
  OuterTaskLinkResourceRefSchema,
  OuterThreadResourceRefSchema,
  OuterLaneResourceRefSchema,
  OuterCallableResourceRefSchema,
  OuterEvidenceResourceRefSchema,
  OuterFilesResourceRefSchema,
  OuterLinkResourceRefSchema,
  OuterProviderCodeResourceRefSchema,
  OuterExtensionResourceRefSchema,
])
export type OuterResourceRef = Schema.Schema.Type<typeof OuterResourceRefSchema>

/** The structured (typed) form of an `outer://` address. */
export const OuterAddressValueSchema = Schema.Struct({
  identity: OuterIdentitySchema,
  space: OuterNameSchema,
  resource: OuterResourceRefSchema,
})
export type OuterAddressValue = Schema.Schema.Type<
  typeof OuterAddressValueSchema
>
/** The wire-side (unbranded) shape of {@link OuterAddressValueSchema}. */
export type OuterAddressValueEncoded =
  (typeof OuterAddressValueSchema)["Encoded"]

export interface OuterAddressResolverAuthority {
  readonly identity: string
  readonly spaces: ReadonlyArray<string>
  readonly resourceKinds?: ReadonlyArray<OuterResourceRef["kind"]>
}

/**
 * Access-dependent resolver guard for callers that already decoded an address.
 * A resolver may only look up addresses for the active identity, allowed
 * spaces, and allowed resource kinds. More specific grant stores can layer on
 * top of this predicate without reopening the grammar.
 */
export function canResolveOuterAddress(input: {
  readonly address: OuterAddressValue
  readonly authority: OuterAddressResolverAuthority
}): boolean {
  if (input.address.identity !== input.authority.identity) return false
  if (!input.authority.spaces.includes(input.address.space)) return false
  if (input.authority.resourceKinds === undefined) return true
  return input.authority.resourceKinds.includes(input.address.resource.kind)
}

/** The structured form of a pinned ref: `name@<contentAddress>`. */
export const OuterPinnedRefValueSchema = Schema.Struct({
  name: OuterNameSchema,
  address: OuterContentAddressSchema,
})
export type OuterPinnedRefValue = Schema.Schema.Type<
  typeof OuterPinnedRefValueSchema
>
/** The wire-side (unbranded) shape of {@link OuterPinnedRefValueSchema}. */
export type OuterPinnedRefValueEncoded =
  (typeof OuterPinnedRefValueSchema)["Encoded"]

export const OuterAddressErrorCodeSchema = Schema.Literals([
  "invalid_scheme",
  "missing_identity",
  "invalid_identity",
  "missing_space",
  "invalid_space",
  "empty_segment",
  "invalid_resource_segment",
  "invalid_resource",
  "invalid_pin",
  "invalid_pin_name",
  "invalid_pin_address",
])
export type OuterAddressErrorCode = Schema.Schema.Type<
  typeof OuterAddressErrorCodeSchema
>

/** The structured error every invalid form produces. */
export const OuterAddressErrorSchema = Schema.Struct({
  code: OuterAddressErrorCodeSchema,
  message: Schema.String,
  input: Schema.String,
  segment: Schema.optional(Schema.String),
})
export type OuterAddressError = Schema.Schema.Type<
  typeof OuterAddressErrorSchema
>

const decodeAddressError = Schema.decodeUnknownSync(OuterAddressErrorSchema)

export function outerAddressError(
  code: OuterAddressErrorCode,
  message: string,
  input: string,
  segment?: string,
): OuterAddressError {
  return decodeAddressError({
    code,
    message,
    input,
    ...(segment === undefined ? {} : { segment }),
  })
}

const decodeIdentity = Schema.decodeUnknownResult(OuterIdentitySchema)
const decodeName = Schema.decodeUnknownResult(OuterNameSchema)
const decodeContentAddress = Schema.decodeUnknownResult(
  OuterContentAddressSchema,
)
const decodeSegment = Schema.decodeUnknownResult(OuterResourceSegmentSchema)

/**
 * Classifies raw resource path segments into the typed vocabulary. Reserved
 * kinds with malformed shapes are structured errors; unknown first segments
 * classify as `extension`.
 */
export function outerResourceRefFromSegments(
  segments: ReadonlyArray<string>,
  input?: string,
): Result.Result<OuterResourceRef, OuterAddressError> {
  const context = input ?? segments.join("/")
  const checked: Array<OuterResourceSegment> = []
  for (const raw of segments) {
    const segment = decodeSegment(raw)
    if (Result.isFailure(segment)) {
      return Result.fail(
        outerAddressError(
          "invalid_resource_segment",
          `Invalid resource segment "${raw}".`,
          context,
          raw,
        ),
      )
    }
    checked.push(segment.success)
  }
  const head = checked[0]
  if (head === undefined) return Result.succeed({ kind: "space" })
  const tail = checked.slice(1)
  const headValue: string = head
  switch (headValue) {
    case "task": {
      const taskId = tail[0]
      if (taskId === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"task" addresses a Task or a Task child: task/<taskId>[/attempts|evidence|artifacts|receipts|links/<id>].`,
            context,
            head,
          ),
        )
      }
      if (tail.length === 1) return Result.succeed({ kind: "task", taskId })
      const childKind = tail[1]
      const childId = tail.length === 3 ? tail[2] : undefined
      if (childKind === undefined || childId === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"task" child addresses require task/<taskId>/<childKind>/<childId>.`,
            context,
            head,
          ),
        )
      }
      switch (childKind) {
        case "attempts":
          return Result.succeed({
            kind: "attempt",
            taskId,
            attemptId: childId,
          })
        case "evidence":
          return Result.succeed({
            kind: "task_evidence",
            taskId,
            evidenceId: childId,
          })
        case "artifacts":
          return Result.succeed({
            kind: "artifact",
            taskId,
            contentAddress: childId,
          })
        case "receipts":
          return Result.succeed({
            kind: "receipt",
            taskId,
            receiptId: childId,
          })
        case "links":
          return Result.succeed({
            kind: "task_link",
            taskId,
            linkId: childId,
          })
        default:
          return Result.fail(
            outerAddressError(
              "invalid_resource",
              `"task" child kind "${childKind}" is not in the Task address vocabulary.`,
              context,
              childKind,
            ),
          )
      }
    }
    case "threads": {
      const threadId = tail.length === 1 ? tail[0] : undefined
      if (threadId === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"threads" addresses a root Task conversation thread: threads/<threadId>.`,
            context,
            head,
          ),
        )
      }
      return Result.succeed({ kind: "threads", threadId })
    }
    case "sessions": {
      return Result.fail(
        outerAddressError(
          "invalid_resource",
          `"sessions" addresses are retired; use threads/<threadId>.`,
          context,
          head,
        ),
      )
    }
    case "lanes": {
      const laneKind = tail[0]
      if (laneKind === undefined || tail.length > 2) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"lanes" addresses a lane or a lane run: lanes/<laneKind>[/<runId>].`,
            context,
            head,
          ),
        )
      }
      const runId = tail[1]
      return runId === undefined
        ? Result.succeed({ kind: "lanes", laneKind })
        : Result.succeed({ kind: "lanes", laneKind, runId })
    }
    case "callables": {
      const raw = tail.length === 1 ? tail[0] : undefined
      if (raw === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"callables" addresses an invokable intent: callables/<name>.`,
            context,
            head,
          ),
        )
      }
      const name = decodeName(raw)
      if (Result.isFailure(name)) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `Callable names are lowercase names; "${raw}" is not one.`,
            context,
            raw,
          ),
        )
      }
      return Result.succeed({ kind: "callables", name: name.success })
    }
    case "evidence": {
      const raw = tail.length === 1 ? tail[0] : undefined
      if (raw === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"evidence" addresses an evidence item: evidence/<contentAddress>.`,
            context,
            head,
          ),
        )
      }
      const address = decodeContentAddress(raw)
      if (Result.isFailure(address)) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `Evidence is content-addressed (sha256:<64 hex>); "${raw}" is not a content address.`,
            context,
            raw,
          ),
        )
      }
      return Result.succeed({ kind: "evidence", address: address.success })
    }
    case "files": {
      const first = tail[0]
      if (first === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"files" addresses a workspace file: files/<path...>.`,
            context,
            head,
          ),
        )
      }
      return Result.succeed({ kind: "files", path: [first, ...tail.slice(1)] })
    }
    case "links": {
      const linkId = tail.length === 1 ? tail[0] : undefined
      if (linkId === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"links" addresses a space-level link: links/<linkId>.`,
            context,
            head,
          ),
        )
      }
      return Result.succeed({ kind: "links", linkId })
    }
    case "roles":
      return Result.fail(
        outerAddressError(
          "invalid_resource",
          "Execution Role addresses are retired.",
          context,
          head,
        ),
      )
    case "provider-code": {
      const providerId = tail.length === 1 ? tail[0] : undefined
      if (providerId === undefined) {
        return Result.fail(
          outerAddressError(
            "invalid_resource",
            `"provider-code" addresses provider code: provider-code/<providerId>.`,
            context,
            head,
          ),
        )
      }
      return Result.succeed({ kind: "provider_code", providerId })
    }
    default:
      return Result.succeed({ kind: "extension", segments: [head, ...tail] })
  }
}

/**
 * The canonical resource path segments for a resource ref. Accepts the
 * wire-side shape so both decoded (branded) and about-to-encode values
 * format; {@link formatOuterAddress} re-validates the assembled string.
 */
export function outerResourceSegments(
  ref: (typeof OuterResourceRefSchema)["Encoded"],
): ReadonlyArray<string> {
  switch (ref.kind) {
    case "space":
      return []
    case "task":
      return ["task", ref.taskId]
    case "attempt":
      return ["task", ref.taskId, "attempts", ref.attemptId]
    case "task_evidence":
      return ["task", ref.taskId, "evidence", ref.evidenceId]
    case "artifact":
      return ["task", ref.taskId, "artifacts", ref.contentAddress]
    case "receipt":
      return ["task", ref.taskId, "receipts", ref.receiptId]
    case "task_link":
      return ["task", ref.taskId, "links", ref.linkId]
    case "threads":
      return ["threads", ref.threadId]
    case "lanes":
      return ref.runId === undefined
        ? ["lanes", ref.laneKind]
        : ["lanes", ref.laneKind, ref.runId]
    case "callables":
      return ["callables", ref.name]
    case "evidence":
      return ["evidence", ref.address]
    case "files":
      return ["files", ...ref.path]
    case "links":
      return ["links", ref.linkId]
    case "provider_code":
      return ["provider-code", ref.providerId]
    case "extension":
      return ref.segments
  }
  return ref satisfies never
}

/**
 * Parses the wire form of an `outer://` address into its typed value.
 * Invalid forms produce structured {@link OuterAddressError}s.
 */
export function parseOuterAddress(
  input: string,
): Result.Result<OuterAddressValue, OuterAddressError> {
  if (!input.startsWith(OUTER_ADDRESS_PREFIX)) {
    return Result.fail(
      outerAddressError(
        "invalid_scheme",
        `Expected an address beginning with "${OUTER_ADDRESS_PREFIX}".`,
        input,
      ),
    )
  }
  const rest = input.slice(OUTER_ADDRESS_PREFIX.length)
  const rawSegments = rest === "" ? [] : rest.split("/")
  const identityRaw = rawSegments[0]
  if (identityRaw === undefined || identityRaw === "") {
    return Result.fail(
      outerAddressError(
        "missing_identity",
        "Expected an identity segment after the scheme.",
        input,
      ),
    )
  }
  for (const raw of rawSegments) {
    if (raw === "") {
      return Result.fail(
        outerAddressError(
          "empty_segment",
          "Address segments must be non-empty (no doubled or trailing slashes).",
          input,
        ),
      )
    }
  }
  const identity = decodeIdentity(identityRaw)
  if (Result.isFailure(identity)) {
    return Result.fail(
      outerAddressError(
        "invalid_identity",
        `Invalid identity segment "${identityRaw}".`,
        input,
        identityRaw,
      ),
    )
  }
  const spaceRaw = rawSegments[1]
  if (spaceRaw === undefined) {
    return Result.fail(
      outerAddressError(
        "missing_space",
        "The space is the addressable unit: expected a space segment after the identity.",
        input,
      ),
    )
  }
  const space = decodeName(spaceRaw)
  if (Result.isFailure(space)) {
    return Result.fail(
      outerAddressError(
        "invalid_space",
        `Invalid space name "${spaceRaw}".`,
        input,
        spaceRaw,
      ),
    )
  }
  const resource = outerResourceRefFromSegments(rawSegments.slice(2), input)
  if (Result.isFailure(resource)) return Result.fail(resource.failure)
  return Result.succeed({
    identity: identity.success,
    space: space.success,
    resource: resource.success,
  })
}

/**
 * Parses the wire form of a pinned ref (`name@<contentAddress>`) into its
 * typed value.
 */
export function parseOuterPinnedRef(
  input: string,
): Result.Result<OuterPinnedRefValue, OuterAddressError> {
  const at = input.indexOf("@")
  if (at < 0) {
    return Result.fail(
      outerAddressError(
        "invalid_pin",
        `Expected a pinned ref of the form name@<contentAddress>.`,
        input,
      ),
    )
  }
  const nameRaw = input.slice(0, at)
  const addressRaw = input.slice(at + 1)
  const name = decodeName(nameRaw)
  if (Result.isFailure(name)) {
    return Result.fail(
      outerAddressError(
        "invalid_pin_name",
        `Invalid pin name "${nameRaw}".`,
        input,
        nameRaw,
      ),
    )
  }
  const address = decodeContentAddress(addressRaw)
  if (Result.isFailure(address)) {
    return Result.fail(
      outerAddressError(
        "invalid_pin_address",
        `Pins are content addresses (sha256:<64 hex>); "${addressRaw}" is not one.`,
        input,
        addressRaw,
      ),
    )
  }
  return Result.succeed({ name: name.success, address: address.success })
}

/**
 * The branded wire form of an `outer://` address — the type new
 * reference-shaped contract fields use (binding rule §2.4 / T1402).
 */
export const OuterAddressSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Result.match(parseOuterAddress(value), {
      onSuccess: () => undefined,
      onFailure: (error) => error.message,
    }),
  ),
).pipe(Schema.brand("OuterAddress"))
export type OuterAddress = Schema.Schema.Type<typeof OuterAddressSchema>

/** The branded wire form of a pinned ref (`name@<contentAddress>`). */
export const OuterPinnedRefSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    Result.match(parseOuterPinnedRef(value), {
      onSuccess: () => undefined,
      onFailure: (error) => error.message,
    }),
  ),
).pipe(Schema.brand("OuterPinnedRef"))
export type OuterPinnedRef = Schema.Schema.Type<typeof OuterPinnedRefSchema>

/**
 * Formats a typed address value into its canonical wire form. The result is
 * re-validated through {@link OuterAddressSchema}, so a structurally invalid
 * hand-built value throws a `SchemaError` instead of emitting a bad address.
 */
export function formatOuterAddress(
  value: OuterAddressValueEncoded,
): OuterAddress {
  const segments = outerResourceSegments(value.resource)
  return OuterAddressSchema.make(
    `${OUTER_ADDRESS_PREFIX}${[value.identity, value.space, ...segments].join("/")}`,
  )
}

/** Formats a typed pinned ref into its canonical wire form. */
export function formatOuterPinnedRef(
  value: OuterPinnedRefValueEncoded,
): OuterPinnedRef {
  return OuterPinnedRefSchema.make(`${value.name}@${value.address}`)
}

const issueFromAddressError = (
  value: string,
  error: OuterAddressError,
): SchemaIssue.Issue =>
  new SchemaIssue.InvalidValue({ message: error.message }, value)

/** Codec between the wire string and the typed address value. */
export const OuterAddressFromStringSchema = Schema.String.pipe(
  Schema.decodeTo(OuterAddressValueSchema, {
    decode: SchemaGetter.transformEffect(
      (
        value: string,
      ): Effect.Effect<OuterAddressValueEncoded, SchemaIssue.Issue> =>
        Result.match(parseOuterAddress(value), {
          onSuccess: (parsed) => Effect.succeed(parsed),
          onFailure: (error) =>
            Effect.fail(issueFromAddressError(value, error)),
        }),
    ),
    encode: SchemaGetter.transform((value: OuterAddressValueEncoded): string =>
      formatOuterAddress(value),
    ),
  }),
)

/** Codec between the wire string and the typed pinned ref. */
export const OuterPinnedRefFromStringSchema = Schema.String.pipe(
  Schema.decodeTo(OuterPinnedRefValueSchema, {
    decode: SchemaGetter.transformEffect(
      (
        value: string,
      ): Effect.Effect<OuterPinnedRefValueEncoded, SchemaIssue.Issue> =>
        Result.match(parseOuterPinnedRef(value), {
          onSuccess: (parsed) => Effect.succeed(parsed),
          onFailure: (error) =>
            Effect.fail(issueFromAddressError(value, error)),
        }),
    ),
    encode: SchemaGetter.transform(
      (value: OuterPinnedRefValueEncoded): string =>
        formatOuterPinnedRef(value),
    ),
  }),
)

export const decodeOuterAddress = Schema.decodeUnknownResult(OuterAddressSchema)
export const decodeOuterAddressValue = Schema.decodeUnknownResult(
  OuterAddressValueSchema,
)
export const decodeOuterAddressFromString = Schema.decodeUnknownResult(
  OuterAddressFromStringSchema,
)
export const decodeOuterPinnedRef =
  Schema.decodeUnknownResult(OuterPinnedRefSchema)
export const decodeOuterPinnedRefValue = Schema.decodeUnknownResult(
  OuterPinnedRefValueSchema,
)
export const decodeOuterPinnedRefFromString = Schema.decodeUnknownResult(
  OuterPinnedRefFromStringSchema,
)
