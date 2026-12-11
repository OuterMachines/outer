import { createHash, createPublicKey, verify } from "node:crypto"
import {
  type ComputerAddressesPayload,
  type SignedComputerAddresses,
  SignedComputerAddressesSchema,
} from "@outer/gate/contracts/computer-addresses"
import { ComputerKeySchema } from "@outer/gate/contracts/computer-pairing"
import { createOuterGatewayFetch } from "@outer/sdk/gate/client"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Cause, Effect, Option, Schema, Semaphore } from "effect"
import type { CertificatePin } from "@main/services/certificate-pins"
import { DesktopAppUnavailable } from "@main/services/desktop-windows"
import type { LogMetadata } from "@main/services/log"
import type {
  RemoteOuter,
  UpdateRemoteOuterInput,
} from "@main/services/server-core"
import {
  readUnverifiedAddressList,
  type UnverifiedAddressList,
} from "@main/services/unverified-address-list"
import { loopbackHost } from "@/shared/network-host"
import {
  normalOuterAddress,
  type OuterAddress,
  type OuterComputer,
  outerAddressHost,
  outerAddressesInOrder,
} from "@/shared/outer-addresses"

const PROBE_PATH = "/gateway/version"
const OVERVIEW_PATH = "/gateway/v1/computers/pair"
const PROBE_WITHIN = "3 seconds"
const OVERVIEW_WITHIN = "10 seconds"
const COMPUTER_KEY_ID_VERSION = "outer.computer-key-id.v1"
const CHECK_AT_MOST_EVERY_MS = 4_000
const RECHECK_AFTER = "5 seconds"
const RECHECKS = 120
const WATCH_EVERY = "10 seconds"
const REFRESH_EVERY_MS = 60_000
const RECOVER_AT_MOST_EVERY_MS = 20_000
const PRESENTED_WAIT = "15 seconds"

const decodeSignedAddresses = Schema.decodeUnknownOption(
  Schema.fromJsonString(SignedComputerAddressesSchema),
)

type ListRefusal =
  | "unreadable"
  | "another-computer"
  | "fingerprint"
  | "signature"
  | "older"
  | "empty"
  | "presented"

const LIST_REFUSAL_REASONS = {
  unreadable: "it could not be read",
  "another-computer": "it belongs to another computer",
  fingerprint: "its certificate does not match its own fingerprint",
  signature: "that computer’s key did not sign it",
  older: "it is older than the list this app holds",
  empty: "it names no address this app may use",
  presented: "the certificate it names is not the one that address presented",
} satisfies Readonly<Record<ListRefusal, string>>

type Recovery =
  | { readonly kind: "held" }
  | {
      readonly kind: "refused"
      readonly host: string
      readonly refusal: ListRefusal
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "unreached" }

type RefusedRecovery = Extract<Recovery, { readonly kind: "refused" }>

const OverviewAnswerSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    computer: Schema.Struct({
      identity: Schema.Struct({ computerId: Schema.String }),
      computerKey: ComputerKeySchema,
    }),
    addresses: Schema.optionalKey(SignedComputerAddressesSchema),
  }),
})

type AnsweringComputer = (typeof OverviewAnswerSchema.Type)["data"]["computer"]

type Refusal = {
  readonly host: string
  readonly certificate: boolean
  readonly pinned: boolean
  readonly untilRestart: boolean
}

type Probe =
  | { readonly kind: "answered" }
  | { readonly kind: "refused"; readonly reason: Refusal }

type SignInCookies = {
  readonly read: (origin: string) => Effect.Effect<string | undefined>
  readonly write: (
    origin: string,
    token: string | undefined,
  ) => Effect.Effect<void>
}

type RemoteOuterDependencies = {
  readonly fetch: typeof fetch
  readonly outers: () => ReadonlyArray<RemoteOuter>
  readonly update: (input: UpdateRemoteOuterInput) => RemoteOuter
  readonly signIn: SignInCookies
  readonly pinsChanged: Effect.Effect<void>
  readonly refusedThisRun: (pin: CertificatePin) => boolean
  readonly moveApp: (origin: string, reload: boolean) => Effect.Effect<void>
  readonly showUnavailable: (message: string) => Effect.Effect<void>
  readonly shownOrigin: () => string | null
  readonly windowOpen: () => boolean
  readonly logInfo: (message: string, data: LogMetadata) => void
  readonly logWarn: (message: string, data: LogMetadata) => void
}

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url)

const sha256Hex = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

const multibaseBytes = (value: string) =>
  value.startsWith("u")
    ? Buffer.from(value.slice(1), "base64url")
    : value.startsWith("ed25519:")
      ? Buffer.from(value.slice("ed25519:".length), "base64url")
      : undefined

const computerKeyIdFor = (publicKeyMultibase: string) =>
  `computer-key:${sha256Hex(
    new TextEncoder().encode(
      canonicalJson({
        schemaVersion: COMPUTER_KEY_ID_VERSION,
        publicKeyMultibase,
      }),
    ),
  ).slice(0, 32)}`

const signedBy = (
  document: SignedComputerAddresses,
  publicKeyMultibase: string,
) =>
  Effect.try(() => {
    const key = multibaseBytes(publicKeyMultibase)
    const signature = multibaseBytes(document.signature)
    if (key === undefined || signature === undefined) return false
    return verify(
      null,
      new TextEncoder().encode(canonicalJson(document.payload)),
      createPublicKey({ key, format: "der", type: "spki" }),
      signature,
    )
  }).pipe(Effect.orElseSucceed(() => false))

const certificateHolds = (document: SignedComputerAddresses) => {
  const certificate = document.payload.certificate
  return (
    certificate === null ||
    sha256Hex(Buffer.from(certificate.der, "base64")) === certificate.sha256
  )
}

const listedAddresses = (
  document: SignedComputerAddresses,
): ReadonlyArray<OuterAddress> =>
  document.payload.addresses.flatMap((entry) => {
    const sha256 = document.payload.certificate?.sha256 ?? null
    if (entry.trust === "pinned-certificate" && sha256 === null) return []
    const address = normalOuterAddress({
      url: entry.url,
      trust: entry.trust,
      certificateSha256: entry.trust === "pinned-certificate" ? sha256 : null,
      optionId: entry.optionId,
    })
    return address === undefined ? [] : [address]
  })

const refusalReason = (address: OuterAddress, cause: unknown): Refusal => ({
  host: hostOf(address.url),
  certificate: String(cause).includes("ERR_CERT"),
  pinned: address.trust === "pinned-certificate",
  untilRestart: false,
})

const hostsOf = (
  reasons: ReadonlyArray<Refusal>,
  matches: (reason: Refusal) => boolean,
) => reasons.filter(matches).map((reason) => reason.host)

const unavailableSentence = (
  outer: RemoteOuter,
  reasons: ReadonlyArray<Refusal>,
  refused: RefusedRecovery | undefined,
) => {
  const certificate = hostsOf(
    reasons,
    (reason) => reason.certificate && !reason.untilRestart,
  )
  const untilRestart = hostsOf(reasons, (reason) => reason.untilRestart)
  const silent = hostsOf(reasons, (reason) => !reason.certificate)
  const parts = [
    ...(certificate.length === 0
      ? []
      : [
          `showed a certificate other than the one this app trusts for it at ${certificate.join(", ")}`,
        ]),
    ...(untilRestart.length === 0
      ? []
      : [
          `showed its new certificate at ${untilRestart.join(", ")} before this app could check it`,
        ]),
    ...(silent.length === 0 ? [] : [`did not answer at ${silent.join(", ")}`]),
  ]
  const listRefused =
    refused === undefined
      ? ""
      : ` The address list it gave at ${refused.host} was refused because ${LIST_REFUSAL_REASONS[refused.refusal]}, so nothing else was sent to it.`
  return parts.length === 0
    ? `Outer on ${outer.name} has no address this app may use.`
    : `Outer on ${outer.name} could not be reached: it ${parts.join(", and ")}.${listRefused}${
        untilRestart.length > 0
          ? " That computer’s certificate changed while this app was open. Quit Outer and open it again to use the new one."
          : certificate.length === 0
            ? ""
            : " If that computer’s certificate was replaced, sign in to it again with the App link from Connect a device on it."
      }`
}

const notOlder = (
  payload: ComputerAddressesPayload,
  held: OuterComputer,
  sameAllowed: boolean,
) => {
  if (payload.generation !== held.generation)
    return payload.generation > held.generation
  return sameAllowed
    ? payload.issuedAt >= held.issuedAt
    : payload.issuedAt > held.issuedAt
}

const sameComputer = (payload: ComputerAddressesPayload, held: OuterComputer) =>
  payload.computer.computerId === held.computerId &&
  payload.keyId === held.keyId &&
  computerKeyIdFor(held.publicKeyMultibase) === held.keyId

const heldComputer = (
  held: OuterComputer,
  payload: ComputerAddressesPayload,
): OuterComputer => ({
  computerId: held.computerId,
  keyId: held.keyId,
  publicKeyMultibase: held.publicKeyMultibase,
  issuedAt: payload.issuedAt,
  generation: payload.generation,
})

type Judged =
  | { readonly kind: "refused"; readonly refusal: ListRefusal }
  | { readonly kind: "accepted"; readonly document: SignedComputerAddresses }

const refusedAs = (refusal: ListRefusal): Judged => ({
  kind: "refused",
  refusal,
})

const judgeRecovered = (
  held: OuterComputer,
  read: Extract<UnverifiedAddressList, { readonly kind: "read" }>,
) =>
  Effect.gen(function* () {
    const decoded =
      read.status === 200 ? decodeSignedAddresses(read.body) : Option.none()
    if (Option.isNone(decoded)) return refusedAs("unreadable")
    const document = decoded.value
    const { payload } = document
    if (!sameComputer(payload, held)) return refusedAs("another-computer")
    if (!certificateHolds(document)) return refusedAs("fingerprint")
    if (!(yield* signedBy(document, held.publicKeyMultibase)))
      return refusedAs("signature")
    if (!notOlder(payload, held, false)) return refusedAs("older")
    if (listedAddresses(document).length === 0) return refusedAs("empty")
    if (payload.certificate?.sha256 !== read.presentedSha256)
      return refusedAs("presented")
    return { kind: "accepted", document } satisfies Judged
  })

const pinsOf = (
  addresses: ReadonlyArray<OuterAddress>,
): ReadonlyArray<CertificatePin> =>
  addresses.flatMap((address) =>
    address.trust === "pinned-certificate" && address.certificateSha256
      ? [
          {
            host: outerAddressHost(address.url),
            sha256: address.certificateSha256,
          },
        ]
      : [],
  )

export const makeRemoteOuter = (dependencies: RemoteOuterDependencies) =>
  Effect.gen(function* () {
    const checking = yield* Semaphore.make(1)
    const gatewayFetch = createOuterGatewayFetch({ fetch: dependencies.fetch })
    let pending: ReadonlyArray<CertificatePin> = []
    let checkedAt = 0
    let lost = false
    let watching = false
    let refreshedAt = 0

    const pins = () => [
      ...dependencies.outers().flatMap((outer) => pinsOf(outer.addresses)),
      ...pending,
    ]

    const probe = (address: OuterAddress): Effect.Effect<Probe> =>
      Effect.tryPromise({
        try: (signal) =>
          dependencies.fetch(new URL(PROBE_PATH, address.url), {
            signal,
            headers: { origin: address.url },
            redirect: "error",
            cache: "no-store",
          }),
        catch: (cause) => cause,
      }).pipe(
        Effect.timeout(PROBE_WITHIN),
        Effect.match({
          onSuccess: (response): Probe =>
            response.headers.get("access-control-allow-origin") === address.url
              ? { kind: "answered" }
              : {
                  kind: "refused",
                  reason: {
                    host: hostOf(address.url),
                    certificate: false,
                    pinned: address.trust === "pinned-certificate",
                    untilRestart: false,
                  },
                },
          onFailure: (cause): Probe => ({
            kind: "refused",
            reason: refusalReason(address, cause),
          }),
        }),
      )

    const tryInOrder = (
      addresses: ReadonlyArray<OuterAddress>,
      lastWorked: string | null,
      skip: string | null,
    ) =>
      Effect.gen(function* () {
        const reasons: Array<Refusal> = []
        for (const address of outerAddressesInOrder(addresses, lastWorked)) {
          if (address.url === skip) continue
          if (
            address.trust === "pinned-certificate" &&
            address.certificateSha256 !== null &&
            dependencies.refusedThisRun({
              host: outerAddressHost(address.url),
              sha256: address.certificateSha256,
            })
          ) {
            reasons.push({
              host: hostOf(address.url),
              certificate: true,
              pinned: true,
              untilRestart: true,
            })
            continue
          }
          const probed = yield* probe(address)
          if (probed.kind === "answered")
            return { origin: Option.some(address.url), reasons }
          reasons.push(probed.reason)
        }
        return { origin: Option.none<string>(), reasons }
      })

    const carrySignIn = (from: string, to: string) =>
      Effect.gen(function* () {
        if (from === to) return
        yield* dependencies.signIn.write(
          to,
          yield* dependencies.signIn.read(from),
        )
      })

    const use = (outer: RemoteOuter, origin: string) =>
      Effect.gen(function* () {
        if (origin === outer.url) return outer
        yield* carrySignIn(outer.url, origin)
        dependencies.logInfo("The app moved to another address of an Outer", {
          profileID: outer.id,
          from: outer.url,
          to: origin,
        })
        return dependencies.update({ id: outer.id, url: origin })
      })

    const outerById = (profileId: string) =>
      Option.fromNullishOr(
        dependencies.outers().find((outer) => outer.id === profileId),
      )

    const accepted = (
      outer: RemoteOuter,
      answering: AnsweringComputer,
      document: SignedComputerAddresses,
    ) =>
      Effect.gen(function* () {
        const held: OuterComputer = outer.computer ?? {
          computerId: answering.identity.computerId,
          keyId: answering.computerKey.keyId,
          publicKeyMultibase: answering.computerKey.publicKeyMultibase,
          issuedAt: document.payload.issuedAt,
          generation: document.payload.generation,
        }
        const { payload } = document
        if (
          !sameComputer(payload, held) ||
          !certificateHolds(document) ||
          !notOlder(payload, held, true)
        )
          return Option.none<OuterComputer>()
        if (!(yield* signedBy(document, held.publicKeyMultibase)))
          return Option.none<OuterComputer>()
        const heldPins = pinsOf(outer.addresses).map((pin) => pin.sha256)
        if (
          outer.computer === null &&
          heldPins.length > 0 &&
          !heldPins.includes(payload.certificate?.sha256 ?? "")
        )
          return Option.none<OuterComputer>()
        return Option.some(heldComputer(held, payload))
      })

    const pinKeys = (addresses: ReadonlyArray<OuterAddress>) =>
      pinsOf(addresses)
        .map((pin) => `${pin.host} ${pin.sha256}`)
        .toSorted()
        .join("\n")

    const adopt = (
      outer: RemoteOuter,
      document: SignedComputerAddresses,
      computer: OuterComputer,
    ) =>
      Effect.gen(function* () {
        const listed = listedAddresses(document)
        const certificateSha256 = document.payload.certificate?.sha256 ?? null
        const inUse = outer.addresses.find(
          (address) => address.url === outer.url,
        )
        const kept =
          inUse?.trust === "pinned-certificate" && certificateSha256 !== null
            ? { ...inUse, certificateSha256 }
            : inUse
        const addresses =
          kept === undefined ||
          listed.some((address) => address.url === kept.url)
            ? listed
            : [...listed, kept]
        const updated = dependencies.update({
          id: outer.id,
          addresses,
          computer,
        })
        if (pinKeys(outer.addresses) !== pinKeys(addresses))
          yield* dependencies.pinsChanged
        return updated
      })

    const recoveries = new Map<
      string,
      { readonly at: number; readonly recovery: Recovery }
    >()
    const recovering = yield* Semaphore.make(1)

    const readRecovered = (outer: RemoteOuter, held: OuterComputer) =>
      Effect.gen(function* () {
        const heldSha256 = new Set(
          pinsOf(outer.addresses).map((pin) => pin.sha256),
        )
        const origins = outerAddressesInOrder(outer.addresses, outer.url)
          .filter((address) => address.trust === "pinned-certificate")
          .map((address) => address.url)
        let outcome: Recovery = { kind: "unreached" }
        for (const origin of origins) {
          const read = yield* readUnverifiedAddressList(
            origin,
            heldSha256,
          ).pipe(
            Effect.tapError((error) =>
              Effect.sync(() =>
                dependencies.logWarn(
                  "An Outer's address list could not be read without its certificate",
                  { profileID: outer.id, origin, reason: error.message },
                ),
              ),
            ),
            Effect.option,
          )
          if (Option.isNone(read)) continue
          if (read.value.kind === "held") {
            if (outcome.kind === "unreached") outcome = { kind: "unchanged" }
            continue
          }
          const presented = read.value.presentedSha256
          const judged = yield* judgeRecovered(held, read.value)
          if (judged.kind === "refused") {
            dependencies.logWarn(
              "An Outer presented a certificate this app has not seen and its address list was refused",
              {
                profileID: outer.id,
                origin,
                presentedSha256: presented,
                refusal: judged.refusal,
              },
            )
            outcome = {
              kind: "refused",
              host: hostOf(origin),
              refusal: judged.refusal,
            }
            continue
          }
          yield* adopt(
            outer,
            judged.document,
            heldComputer(held, judged.document.payload),
          )
          dependencies.logInfo(
            "An Outer presented a new certificate and the app took it from its signed address list",
            {
              profileID: outer.id,
              origin,
              certificateSha256: presented,
              generation: judged.document.payload.generation,
            },
          )
          return { kind: "held" } satisfies Recovery
        }
        return outcome
      })

    const recover = (profileId: string) =>
      recovering.withPermits(1)(
        Effect.gen(function* () {
          const outer = Option.getOrUndefined(outerById(profileId))
          if (outer === undefined || outer.computer === null)
            return { kind: "unchanged" } satisfies Recovery
          const last = recoveries.get(profileId)
          if (
            last !== undefined &&
            Date.now() - last.at < RECOVER_AT_MOST_EVERY_MS
          )
            return last.recovery
          const recovery = yield* readRecovered(outer, outer.computer)
          if (recovery.kind === "unreached") recoveries.delete(profileId)
          else recoveries.set(profileId, { at: Date.now(), recovery })
          if (
            recovery.kind === "held" &&
            dependencies.shownOrigin() === outer.url
          ) {
            lost = true
            yield* Effect.forkDetach(Effect.suspend(() => check))
          }
          return recovery
        }),
      )

    const firstWorking = (
      outer: RemoteOuter,
      lastWorked: string | null,
      skip: string | null,
    ) =>
      Effect.gen(function* () {
        const found = yield* tryInOrder(outer.addresses, lastWorked, skip)
        if (
          Option.isSome(found.origin) ||
          !found.reasons.some(
            (reason) =>
              reason.certificate && reason.pinned && !reason.untilRestart,
          )
        )
          return { ...found, refused: undefined }
        const recovery = yield* recover(outer.id)
        const recovered = Option.getOrUndefined(outerById(outer.id))
        if (recovery.kind === "held" && recovered !== undefined)
          return {
            ...(yield* tryInOrder(recovered.addresses, lastWorked, skip)),
            refused: undefined,
          }
        return {
          ...found,
          refused: recovery.kind === "refused" ? recovery : undefined,
        }
      })

    const recoverPresented = (pin: CertificatePin) =>
      Effect.gen(function* () {
        for (const outer of dependencies.outers()) {
          const here = pinsOf(outer.addresses).filter(
            (held) => held.host === pin.host,
          )
          if (
            here.length === 0 ||
            here.some((held) => held.sha256 === pin.sha256)
          )
            continue
          dependencies.logInfo(
            "The window met a certificate this app has not seen on an Outer's address and waits for that Outer's signed address list",
            {
              profileID: outer.id,
              host: pin.host,
              presentedSha256: pin.sha256,
            },
          )
          const recovery = yield* recover(outer.id)
          dependencies.logInfo(
            "The window's wait for an Outer's signed address list ended",
            { profileID: outer.id, host: pin.host, recovery: recovery.kind },
          )
        }
      }).pipe(Effect.timeoutOption(PRESENTED_WAIT), Effect.asVoid)

    const refresh = (profileId: string) =>
      Effect.gen(function* () {
        const outer = Option.getOrUndefined(outerById(profileId))
        if (outer === undefined) return
        const token = yield* dependencies.signIn.read(outer.url)
        if (token === undefined) return
        const payload = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await gatewayFetch(
              new URL(OVERVIEW_PATH, outer.url),
              {
                headers: { authorization: `Bearer ${token}` },
                redirect: "error",
                cache: "no-store",
                signal,
              },
            )
            return response.ok ? await response.json() : null
          },
          catch: (cause) => cause,
        }).pipe(Effect.timeout(OVERVIEW_WITHIN))
        const answer = Option.getOrUndefined(
          Schema.decodeUnknownOption(OverviewAnswerSchema)(payload),
        )
        if (answer !== undefined) refreshedAt = Date.now()
        const document = answer?.data.addresses
        if (answer === undefined || document === undefined) return
        const computer = yield* accepted(outer, answer.data.computer, document)
        if (Option.isNone(computer)) {
          dependencies.logWarn(
            "An Outer answered with an address list this app could not trust",
            { profileID: outer.id, url: outer.url },
          )
          return
        }
        const updated = yield* adopt(outer, document, computer.value)
        dependencies.logInfo("The app read an Outer's address list", {
          profileID: outer.id,
          addresses: updated.addresses.map((address) => address.url),
          certificateSha256: document.payload.certificate?.sha256 ?? null,
          generation: document.payload.generation,
        })
        const current = updated.addresses.find(
          (address) => address.url === updated.url,
        )
        if (
          current?.trust === "none" &&
          !loopbackHost(outerAddressHost(current.url)) &&
          outerAddressesInOrder(updated.addresses, null)[0]?.trust !== "none"
        ) {
          const found = yield* firstWorking(updated, null, null)
          if (Option.isSome(found.origin)) {
            const moved = yield* use(updated, found.origin.value)
            if (updated.active) yield* dependencies.moveApp(moved.url, false)
          }
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.sync(() => {
                refreshedAt = 0
                dependencies.logWarn(
                  "An Outer's address list could not be read",
                  {
                    profileID: profileId,
                    cause: String(cause).slice(0, 400),
                  },
                )
              }),
        ),
      )

    const open = (profileId: string) =>
      Effect.gen(function* () {
        const outer = Option.getOrUndefined(outerById(profileId))
        if (outer === undefined)
          return yield* new DesktopAppUnavailable({
            message: "This Outer is no longer saved in the app.",
          })
        const found = yield* firstWorking(outer, outer.url, null)
        if (Option.isNone(found.origin))
          return yield* new DesktopAppUnavailable({
            message: unavailableSentence(outer, found.reasons, found.refused),
          })
        return (yield* use(outer, found.origin.value)).url
      })

    const checkOnce = checking.withPermits(1)(
      Effect.gen(function* () {
        if (Date.now() - checkedAt < CHECK_AT_MOST_EVERY_MS) return "settled"
        checkedAt = Date.now()
        const outer = dependencies
          .outers()
          .find((candidate) => candidate.active)
        if (outer === undefined) return "settled"
        const found = yield* firstWorking(outer, outer.url, null)
        if (Option.isNone(found.origin)) {
          dependencies.logWarn("No address of the Outer in use answered", {
            profileID: outer.id,
            reasons: found.reasons,
          })
          lost = true
          if (
            (found.refused !== undefined ||
              found.reasons.some((reason) => reason.untilRestart)) &&
            dependencies.windowOpen()
          )
            yield* dependencies.showUnavailable(
              unavailableSentence(outer, found.reasons, found.refused),
            )
          return "lost"
        }
        const current = Option.getOrElse(outerById(outer.id), () => outer)
        if (found.origin.value === current.url && !lost) return "settled"
        const moved = yield* use(current, found.origin.value)
        yield* dependencies.moveApp(moved.url, lost)
        lost = false
        yield* refresh(outer.id)
        return "settled"
      }),
    )

    const check: Effect.Effect<void> = Effect.suspend(() => {
      if (watching) return Effect.void
      watching = true
      return Effect.gen(function* () {
        for (let attempt = 0; attempt < RECHECKS; attempt += 1) {
          if ((yield* checkOnce) === "settled" && !lost) break
          yield* Effect.sleep(RECHECK_AFTER)
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            watching = false
          }),
        ),
      )
    })

    const watch = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(WATCH_EVERY)
        const outer = dependencies
          .outers()
          .find((candidate) => candidate.active)
        if (outer === undefined || !dependencies.windowOpen()) continue
        const shown = dependencies.shownOrigin()
        if (shown !== null && shown !== outer.url) continue
        if (shown === null) lost = true
        yield* check
        if (!lost && Date.now() - refreshedAt > REFRESH_EVERY_MS)
          yield* refresh(outer.id)
      }
    })

    const withPendingPins = <A, E, R>(
      addresses: ReadonlyArray<OuterAddress>,
      effect: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          const added = pinsOf(addresses)
          pending = [...pending, ...added]
          if (added.length > 0) yield* dependencies.pinsChanged
          return added
        }),
        () => effect,
        (added) =>
          Effect.sync(() => {
            pending = pending.filter((pin) => !added.includes(pin))
          }),
      )

    return {
      pins,
      open,
      refresh,
      check,
      watch,
      withPendingPins,
      recoverPresented,
      activeOrigin: () =>
        dependencies.outers().find((outer) => outer.active)?.url ?? null,
    }
  })
