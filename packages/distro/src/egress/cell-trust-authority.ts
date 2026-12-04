import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto"
import { isIPv4 } from "node:net"
import tls from "node:tls"
import { encodeCertificate, pem } from "#outer/crypto/x509"

const DEFAULT_LIFETIME_MILLISECONDS = 24 * 60 * 60 * 1000
const MAXIMUM_ISSUED_LEAVES = 64
const HOSTNAME_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/u

export class CellTrustAuthorityError extends Error {
  readonly code: "disposed" | "invalid_hostname" | "leaf_limit"
  constructor(code: CellTrustAuthorityError["code"], message: string) {
    super(message)
    this.name = "CellTrustAuthorityError"
    this.code = code
  }
}

function isBrokerableHostname(hostname: string) {
  if (isIPv4(hostname)) return true
  if (hostname.length === 0 || hostname.length > 253) return false
  return hostname.split(".").every((label) => HOSTNAME_LABEL.test(label))
}

export type CellTrustAuthority = {
  readonly launchId: string
  readonly certificateAuthorityPem: string
  readonly certificateAuthorityFingerprint: string
  readonly notBefore: string
  readonly notAfter: string
  readonly secureContextFor: (hostname: string) => tls.SecureContext
  readonly issuedHostnames: () => ReadonlyArray<string>
  readonly kept: () => KeptCellTrustAuthority | undefined
  readonly renewsAt: () => number
  readonly renew: (now: Date) => boolean
  readonly disposed: () => boolean
  readonly dispose: () => void
}

export type KeptCellTrustAuthority = {
  readonly launchId: string
  readonly certificateAuthorityPem: string
  readonly certificateAuthorityFingerprint: string
  readonly privateKeyPem: string
  readonly notBefore: string
  readonly notAfter: string
}

const ORGANIZATION_NAME = "Outer cell egress broker"
const VALID_BEFORE_ISSUE_MILLISECONDS = 60_000

function authorityNameOf(launchId: string) {
  return {
    commonName: `outer-cell-broker ${launchId}`,
    organizationName: ORGANIZATION_NAME,
  }
}

type AuthorityKeys = {
  readonly privateKey: KeyObject
  readonly publicKey: KeyObject
}

type IssuedAuthority = {
  readonly certificateAuthorityPem: string
  readonly certificateAuthorityFingerprint: string
  readonly notBefore: Date
  readonly notAfter: Date
}

function issueAuthority(input: {
  readonly launchId: string
  readonly keys: AuthorityKeys
  readonly now: Date
  readonly lifetimeMilliseconds: number
}): IssuedAuthority {
  const notBefore = new Date(
    input.now.getTime() - VALID_BEFORE_ISSUE_MILLISECONDS,
  )
  const notAfter = new Date(input.now.getTime() + input.lifetimeMilliseconds)
  const authorityName = authorityNameOf(input.launchId)
  const authorityDer = encodeCertificate({
    subject: authorityName,
    issuer: authorityName,
    subjectPublicKey: input.keys.publicKey,
    issuerPrivateKey: input.keys.privateKey,
    issuerPublicKey: input.keys.publicKey,
    notBefore,
    notAfter,
    profile: { kind: "authority" },
  })
  return {
    certificateAuthorityPem: pem("CERTIFICATE", authorityDer),
    certificateAuthorityFingerprint: `sha256:${createHash("sha256").update(authorityDer).digest("hex")}`,
    notBefore,
    notAfter,
  }
}

function lifetimeOf(issued: IssuedAuthority) {
  return (
    issued.notAfter.getTime() -
    issued.notBefore.getTime() -
    VALID_BEFORE_ISSUE_MILLISECONDS
  )
}

function trustAuthorityFrom(input: {
  readonly launchId: string
  readonly keys: AuthorityKeys
  readonly issued: IssuedAuthority
}): CellTrustAuthority {
  const authorityName = authorityNameOf(input.launchId)
  let authorityKeys: AuthorityKeys | null = input.keys
  let issued = input.issued
  const leaves = new Map<string, tls.SecureContext>()
  let disposed = false

  return {
    launchId: input.launchId,
    get certificateAuthorityPem() {
      return issued.certificateAuthorityPem
    },
    get certificateAuthorityFingerprint() {
      return issued.certificateAuthorityFingerprint
    },
    get notBefore() {
      return issued.notBefore.toISOString()
    },
    get notAfter() {
      return issued.notAfter.toISOString()
    },
    secureContextFor: (rawHostname) => {
      if (disposed || !authorityKeys) {
        throw new CellTrustAuthorityError(
          "disposed",
          "Cell trust authority was disposed with its launch.",
        )
      }
      const hostname = rawHostname.toLowerCase()
      if (!isBrokerableHostname(hostname)) {
        throw new CellTrustAuthorityError(
          "invalid_hostname",
          "Cell trust issues leaves only for DNS hostnames and IPv4 literals.",
        )
      }
      const cached = leaves.get(hostname)
      if (cached) return cached
      if (leaves.size >= MAXIMUM_ISSUED_LEAVES) {
        throw new CellTrustAuthorityError(
          "leaf_limit",
          "Cell trust authority reached its issued-leaf ceiling for this launch.",
        )
      }
      const leafKeys = generateKeyPairSync("ec", { namedCurve: "P-256" })
      const leafDer = encodeCertificate({
        subject: { commonName: hostname, organizationName: ORGANIZATION_NAME },
        issuer: authorityName,
        subjectPublicKey: leafKeys.publicKey,
        issuerPrivateKey: authorityKeys.privateKey,
        issuerPublicKey: authorityKeys.publicKey,
        notBefore: issued.notBefore,
        notAfter: issued.notAfter,
        profile: { kind: "server", hostname },
      })
      const context = tls.createSecureContext({
        key: leafKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
        cert: `${pem("CERTIFICATE", leafDer)}${issued.certificateAuthorityPem}`,
      })
      leaves.set(hostname, context)
      return context
    },
    issuedHostnames: () => [...leaves.keys()],
    kept: () =>
      authorityKeys === null
        ? undefined
        : {
            launchId: input.launchId,
            certificateAuthorityPem: issued.certificateAuthorityPem,
            certificateAuthorityFingerprint:
              issued.certificateAuthorityFingerprint,
            privateKeyPem: authorityKeys.privateKey
              .export({ type: "pkcs8", format: "pem" })
              .toString(),
            notBefore: issued.notBefore.toISOString(),
            notAfter: issued.notAfter.toISOString(),
          },
    renewsAt: () =>
      issued.notBefore.getTime() +
      VALID_BEFORE_ISSUE_MILLISECONDS +
      lifetimeOf(issued) / 2,
    renew: (now) => {
      if (disposed || authorityKeys === null) return false
      issued = issueAuthority({
        launchId: input.launchId,
        keys: authorityKeys,
        now,
        lifetimeMilliseconds: lifetimeOf(issued),
      })
      leaves.clear()
      return true
    },
    disposed: () => disposed,
    dispose: () => {
      disposed = true
      authorityKeys = null
      leaves.clear()
    },
  }
}

export function restoreCellTrustAuthority(
  kept: KeptCellTrustAuthority,
): CellTrustAuthority {
  const privateKey = createPrivateKey(kept.privateKeyPem)
  return trustAuthorityFrom({
    launchId: kept.launchId,
    keys: { privateKey, publicKey: createPublicKey(privateKey) },
    issued: {
      certificateAuthorityPem: kept.certificateAuthorityPem,
      certificateAuthorityFingerprint: kept.certificateAuthorityFingerprint,
      notBefore: new Date(kept.notBefore),
      notAfter: new Date(kept.notAfter),
    },
  })
}

export function createCellTrustAuthority(input: {
  readonly launchId: string
  readonly now?: Date
  readonly lifetimeMilliseconds?: number
}): CellTrustAuthority {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" })
  return trustAuthorityFrom({
    launchId: input.launchId,
    keys,
    issued: issueAuthority({
      launchId: input.launchId,
      keys,
      now: input.now ?? new Date(),
      lifetimeMilliseconds:
        input.lifetimeMilliseconds ?? DEFAULT_LIFETIME_MILLISECONDS,
    }),
  })
}

export type HeldCellTrustAuthority = {
  readonly trust: CellTrustAuthority
  readonly release: () => void
}

type InstanceCellTrustAuthorities = {
  readonly hold: () => HeldCellTrustAuthority
  readonly dispose: () => void
}

type InstanceAuthority = {
  readonly trust: CellTrustAuthority
  readonly rotatesAt: number
  holders: number
}

export function createInstanceCellTrustAuthorities(input: {
  readonly instanceId: string
  readonly lifetimeMilliseconds?: number
  readonly now?: () => Date
}): InstanceCellTrustAuthorities {
  const now = input.now ?? (() => new Date())
  const lifetime = input.lifetimeMilliseconds ?? DEFAULT_LIFETIME_MILLISECONDS
  const retired = new Set<InstanceAuthority>()
  let current: InstanceAuthority | undefined
  let generation = 0
  let disposed = false
  const issue = () => {
    const issuedAt = now()
    generation += 1
    const authority: InstanceAuthority = {
      trust: createCellTrustAuthority({
        launchId: `${input.instanceId}#${generation}`,
        now: issuedAt,
        lifetimeMilliseconds: lifetime,
      }),
      rotatesAt: issuedAt.getTime() + lifetime / 2,
      holders: 0,
    }
    return authority
  }
  const retire = (authority: InstanceAuthority) => {
    if (authority.holders === 0) authority.trust.dispose()
    else retired.add(authority)
  }
  return {
    hold: () => {
      if (disposed)
        throw new CellTrustAuthorityError(
          "disposed",
          "The place instance's trust authority was disposed with the instance.",
        )
      if (current === undefined || now().getTime() >= current.rotatesAt) {
        if (current !== undefined) retire(current)
        current = issue()
      }
      const held = current
      held.holders += 1
      let released = false
      return {
        trust: held.trust,
        release: () => {
          if (released) return
          released = true
          held.holders -= 1
          if (held.holders === 0 && retired.delete(held)) held.trust.dispose()
        },
      }
    },
    dispose: () => {
      disposed = true
      current?.trust.dispose()
      current = undefined
      for (const authority of retired) authority.trust.dispose()
      retired.clear()
    },
  }
}
