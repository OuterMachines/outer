import { createHash } from "node:crypto"
import {
  COMPUTER_TLS_SERVER_NAME,
  type SignedComputerAddresses,
} from "@outer/gate/contracts/computer-addresses"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { SharedSpaceOwnerComputer } from "@outer/gate/contracts/shared-spaces"
import { Effect, Option, Predicate } from "effect"
import { localComputerAddresses } from "#outer/computers/computer-address-exchange"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { pem } from "#outer/crypto/x509"
import type { PeerTls } from "#outer/fleet/peer-dial"
import { isLoopbackHostname } from "#outer/computers/network-address"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { networkOptionsView } from "#outer/network-options/service"
import { spaceAvatarForScreen } from "#outer/spaces/space-avatar"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { readPersonName } from "#outer/users/person-name"

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().replace(/\/+$/u, "")
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null
    return parsed.origin
  } catch {
    return null
  }
}

export function ownerFleetAddresses(input: {
  readonly ownerPersonId: string
  readonly requestOrigin?: string | null | undefined
}) {
  return Effect.gen(function* () {
    const seen = new Set<string>()
    const add = (value: string | null | undefined) => {
      const origin = normalizeOrigin(value)
      if (origin !== null) seen.add(origin)
    }

    add(input.requestOrigin)

    const computerIdentity = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isSome(computerIdentity)) {
      const current = yield* computerIdentity.value
        .current()
        .pipe(Effect.orElseSucceed(() => null))
      if (current !== null) {
        const view = yield* networkOptionsView({
          personId: input.ownerPersonId,
          computerId: current.computerId,
        }).pipe(Effect.orElseSucceed(() => null))
        if (view !== null) {
          for (const option of view.options) {
            for (const address of option.addresses ?? []) {
              add(address.url)
            }
          }
        }
      }
    }

    const pairingRepo = yield* Effect.serviceOption(
      OuterComputerPairingRepository,
    )
    if (Option.isSome(pairingRepo)) {
      const peers = yield* pairingRepo.value
        .listActivePairedComputers({ personId: input.ownerPersonId })
        .pipe(Effect.orElseSucceed(() => []))
      for (const pair of peers) {
        if (pair.status !== "active" || pair.revokedAt !== null) continue
        for (const address of pair.peerAddresses?.payload.addresses ?? []) {
          add(address.url)
        }
        add(pair.peerGatewayUrl)
      }
    }

    const offered = [...seen]
    const reachableElsewhere = offered.filter(
      (origin) => !isLoopbackHostname(new URL(origin).hostname),
    )
    return reachableElsewhere.length > 0 ? reachableElsewhere : offered
  })
}

export type RoomComputerTarget = {
  readonly computerId: string
  readonly url: string
  readonly tls: PeerTls | undefined
}

const TARGET_RANK = { pinned: 0, public: 1, loopback: 2 } as const

type RankedTarget = {
  readonly rank: number
  readonly url: string
  readonly tls: PeerTls | undefined
}

function pinnedTls(computer: SharedSpaceOwnerComputer): PeerTls | undefined {
  const certificate = computer.certificate
  if (certificate === null) return undefined
  const der = Buffer.from(certificate.der, "base64")
  if (createHash("sha256").update(der).digest("hex") !== certificate.sha256)
    return undefined
  return { ca: pem("CERTIFICATE", der), serverName: COMPUTER_TLS_SERVER_NAME }
}

export function roomComputerTargets(
  computer: SharedSpaceOwnerComputer,
): ReadonlyArray<RoomComputerTarget> {
  const tls = pinnedTls(computer)
  return computer.addresses
    .flatMap((entry): ReadonlyArray<RankedTarget> => {
      if (!URL.canParse(entry.url)) return []
      const url = new URL(entry.url)
      if (url.protocol === "https:" && entry.trust === "pinned-certificate")
        return tls === undefined
          ? []
          : [{ rank: TARGET_RANK.pinned, url: url.origin, tls }]
      if (url.protocol === "https:" && entry.trust === "public-certificate")
        return [{ rank: TARGET_RANK.public, url: url.origin, tls: undefined }]
      if (url.protocol === "http:" && isLoopbackHostname(url.hostname))
        return [{ rank: TARGET_RANK.loopback, url: url.origin, tls: undefined }]
      return []
    })
    .toSorted((left, right) => left.rank - right.rank)
    .map(({ url, tls: pinned }) => ({
      computerId: computer.computerId,
      url,
      tls: pinned,
    }))
}

function roomComputerOf(
  document: SignedComputerAddresses,
): SharedSpaceOwnerComputer {
  const { payload } = document
  const listed = payload.addresses
    .filter(
      (entry) =>
        entry.trust !== "pinned-certificate" || payload.certificate !== null,
    )
    .map((entry) => ({ url: entry.url, trust: entry.trust }))
  const reachableElsewhere = listed.filter(
    (entry) => !isLoopbackHostname(new URL(entry.url).hostname),
  )
  return {
    computerId: payload.computer.computerId,
    certificate: payload.certificate,
    addresses: reachableElsewhere.length > 0 ? reachableElsewhere : listed,
  }
}

export function ownerRoomComputers(ownerPersonId: string) {
  return Effect.gen(function* () {
    const here = yield* localComputerAddresses
    const pairingRepo = yield* Effect.serviceOption(
      OuterComputerPairingRepository,
    )
    const peers = Option.isSome(pairingRepo)
      ? yield* pairingRepo.value
          .listActivePairedComputers({ personId: ownerPersonId })
          .pipe(Effect.orElseSucceed(() => []))
      : []
    const others = peers.flatMap((pair) => {
      const document = pair.peerAddresses
      return pair.status === "active" &&
        pair.revokedAt === null &&
        Predicate.isNotNullish(document) &&
        document.payload.computer.computerId !==
          here.payload.computer.computerId
        ? [roomComputerOf(document)]
        : []
    })
    return [roomComputerOf(here), ...others].filter(
      (computer) => computer.addresses.length > 0,
    )
  })
}

export function ownerDisplayNameOf(personId: string) {
  return readPersonName({ actingPrincipal: personRef(personId) }).pipe(
    Effect.map((result) => result.name),
    Effect.orElseSucceed(() => null),
  )
}

type SpaceDisplayMeta = {
  readonly name: string
  readonly description: string | null
  readonly spaceAvatar: string | undefined
  readonly spaceColor: string | undefined
}

export function spaceDisplayMetaOf(
  spaceId: string,
  fallbackSlug: string,
): Effect.Effect<SpaceDisplayMeta> {
  return Effect.gen(function* () {
    const empty: SpaceDisplayMeta = {
      name: fallbackSlug,
      description: null,
      spaceAvatar: undefined,
      spaceColor: undefined,
    }
    const store = yield* Effect.serviceOption(SpaceRulesStore)
    if (Option.isNone(store)) return empty
    const view = yield* store.value
      .current(spaceId)
      .pipe(Effect.orElseSucceed(() => null))
    if (view === null) return empty
    const avatar = yield* spaceAvatarForScreen(view.file.avatar)
    return {
      name: view.file.name?.trim() || fallbackSlug,
      description: view.file.description?.trim() || null,
      spaceAvatar: avatar,
      spaceColor: view.file.color?.trim() || undefined,
    }
  })
}
