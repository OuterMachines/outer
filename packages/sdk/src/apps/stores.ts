import { AppScopeSchema } from "@outer/gate/contracts/apps"
import {
  FleetDevicePublicKeySchema,
  SignedFleetAppGrantSchema,
  SignedManagedWorkloadCredentialSchema,
} from "@outer/gate/contracts/fleet-authority"
import { FleetPairingTrustPresentationSchema } from "@outer/gate/contracts/fleet-pairing"
import { SignedFleetRosterSchema } from "@outer/gate/contracts/fleet-roster"
import { Schema } from "effect"
import {
  createLocalStorageJsonStore,
  createMemoryJsonStore,
} from "#internal.js"
import type { OuterAppCredential, OuterAppCredentialStore } from "#types.js"

const StoredOuterAppCredentialSchema = Schema.Struct({
  token: Schema.String,
  managedWorkloadCredential: Schema.optionalKey(
    SignedManagedWorkloadCredentialSchema,
  ),
  connectionId: Schema.optionalKey(Schema.String),
  userId: Schema.optionalKey(Schema.String),
  appId: Schema.optionalKey(Schema.String),
  scopes: Schema.optionalKey(Schema.Array(AppScopeSchema)),
  pairedAt: Schema.optionalKey(Schema.String),
  fleet: Schema.optionalKey(
    Schema.Struct({
      devicePublicKey: FleetDevicePublicKeySchema,
      trust: FleetPairingTrustPresentationSchema,
      grant: SignedFleetAppGrantSchema,
      roster: SignedFleetRosterSchema,
    }),
  ),
})

export function createMemoryCredentialStore(): OuterAppCredentialStore {
  return createMemoryJsonStore<OuterAppCredential>()
}

export function createEnvCredentialStore(
  appId: string,
): OuterAppCredentialStore | null {
  const token = readEnv("OUTER_APP_TOKEN")
  if (!token) return null

  return {
    get: () => ({
      token,
      appId: readEnv("OUTER_APP_ID") ?? appId,
      connectionId: readEnv("OUTER_APP_CONNECTION_ID"),
    }),
    set: () => undefined,
    delete: () => undefined,
  }
}

export function createDefaultCredentialStore(
  appId: string,
): OuterAppCredentialStore {
  const key = `outer.apps.credential.${appId}`
  return (
    createEnvCredentialStore(appId) ??
    createLocalStorageJsonStore<OuterAppCredential>(
      key,
      Schema.is(StoredOuterAppCredentialSchema),
    ) ??
    createMemoryCredentialStore()
  )
}

function readEnv(name: string): string | undefined {
  const value =
    // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
    (
      globalThis as {
        process?: {
          env?: Record<string, string | undefined>
        }
      }
    ).process?.env?.[name]
  return value?.trim() || undefined
}
