import { Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"

const APP_PAIRING_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
const APP_PAIRING_CODE_LENGTH = 8

export function normalizeAppPairingCode(code: string): string {
  return code.replace(/[\s-]/gu, "").toUpperCase()
}

export function formatAppPairingCode(code: string): string {
  const normalized = normalizeAppPairingCode(code)
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`
}

export const mintAppPairingCode = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto
  let code = ""
  while (code.length < APP_PAIRING_CODE_LENGTH)
    code +=
      APP_PAIRING_CODE_ALPHABET[
        yield* crypto.randomIntBetween(0, APP_PAIRING_CODE_ALPHABET.length, {
          halfOpen: true,
        })
      ]
  return code
})
