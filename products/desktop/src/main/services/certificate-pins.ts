import { createHash } from "node:crypto"
import { session as electronSession, type Session } from "electron"
import { Effect } from "effect"

export type CertificatePin = {
  readonly host: string
  readonly sha256: string
}

const ACCEPT = 0
const CHROMIUM_DECIDES = -3

const derSha256 = (certificatePem: string) =>
  createHash("sha256")
    .update(
      Buffer.from(
        certificatePem.replace(/-----[A-Z ]+-----|\s/gu, ""),
        "base64",
      ),
    )
    .digest("hex")

const pinnedHost = (hostname: string) =>
  hostname.replace(/^\[|\]$/gu, "").toLowerCase()

const pinKey = (pin: CertificatePin) => `${pin.host} ${pin.sha256}`

export const installCertificatePins = (input: {
  readonly pins: () => ReadonlyArray<CertificatePin>
  readonly presented: (pin: CertificatePin) => Promise<void>
}) => {
  const refused = new Set<string>()
  let probeGeneration = 0
  const isPinned = (seen: CertificatePin) =>
    input.pins().some((pin) => pinKey(pin) === pinKey(seen))
  const verifier =
    (window: boolean): Parameters<Session["setCertificateVerifyProc"]>[0] =>
    (request, callback) => {
      const seen = {
        host: pinnedHost(request.hostname),
        sha256: derSha256(request.certificate.data),
      }
      if (isPinned(seen)) {
        callback(ACCEPT)
        return
      }
      if (
        !window ||
        request.errorCode === 0 ||
        !input.pins().some((pin) => pin.host === seen.host)
      ) {
        callback(CHROMIUM_DECIDES)
        return
      }
      void input
        .presented(seen)
        .catch(() => undefined)
        .then(() => {
          if (isPinned(seen)) {
            callback(ACCEPT)
            return
          }
          refused.add(pinKey(seen))
          callback(CHROMIUM_DECIDES)
        })
    }
  const probeSession = () => {
    const probe = electronSession.fromPartition(
      `outer-addresses-${probeGeneration}`,
    )
    probe.setCertificateVerifyProc(verifier(false))
    return probe
  }
  electronSession.defaultSession.setCertificateVerifyProc(verifier(true))
  let probe = probeSession()
  return {
    probe: () => probe,
    refusedThisRun: (pin: CertificatePin) => refused.has(pinKey(pin)),
    changed: Effect.sync(() => {
      probeGeneration += 1
      probe = probeSession()
    }),
  }
}
