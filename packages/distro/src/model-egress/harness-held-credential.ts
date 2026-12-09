import type { ProcessorHarnessEgressRoute } from "@outer/services/model"
import type { ExecutorClass } from "@outer/settlement"
import { Clock, Data, Effect } from "effect"
import type { GatewayProviderAuthRecord } from "#outer/gateway/http/types"
import type { SelectedHarnessEgressRoute } from "#outer/model-egress/harness-egress-routes"
import type { ProviderAuthPinnedConnection } from "#outer/users/provider-auth-repository"

export class HarnessHeldCredentialRefusal extends Data.TaggedError(
  "HarnessHeldCredentialRefusal",
)<{
  readonly code:
    | "harness_credential_not_held"
    | "harness_credential_unavailable"
    | "harness_credential_expired"
  readonly message: string
}> {}

export function harnessHoldsCredential(route: ProcessorHarnessEgressRoute) {
  return route.credentialPresentation.kind === "harness_held"
}

export function readHarnessHeldCredential<E, R>(input: {
  readonly executorClass: ExecutorClass | undefined
  readonly selected: SelectedHarnessEgressRoute | undefined
  readonly personId: string
  readonly connectionPersonId: string
  readonly listCredentials: (request: {
    readonly personId: string
    readonly providerIds: ReadonlySet<string>
    readonly pinned: ProviderAuthPinnedConnection
  }) => Effect.Effect<ReadonlyArray<GatewayProviderAuthRecord>, E, R>
}): Effect.Effect<
  { readonly credential: string },
  HarnessHeldCredentialRefusal,
  R
> {
  return Effect.gen(function* () {
    const selected = input.selected
    if (
      input.executorClass !== "unconfined" ||
      input.connectionPersonId !== input.personId ||
      selected === undefined ||
      !harnessHoldsCredential(selected.route)
    )
      return yield* new HarnessHeldCredentialRefusal({
        code: "harness_credential_not_held",
        message:
          "Only a harness whose selected account it holds itself, running unconfined on its person's own computer, may read that account's credential.",
      })
    const providerId = selected.route.credentialProviderId
    const records = yield* input
      .listCredentials({
        personId: input.personId,
        providerIds: new Set([providerId]),
        pinned: { providerId, connectionId: selected.connectionId },
      })
      .pipe(
        Effect.mapError(
          () =>
            new HarnessHeldCredentialRefusal({
              code: "harness_credential_unavailable",
              message: `The ${providerId} account this Attempt was admitted with could not be read.`,
            }),
        ),
      )
    const record = records.find(
      (candidate) =>
        candidate.providerId === providerId &&
        candidate.connectionId === selected.connectionId &&
        candidate.connected,
    )
    const credential = record?.credential ?? null
    if (
      credential === null ||
      !selected.route.credentialKinds.includes(credential.type)
    )
      return yield* new HarnessHeldCredentialRefusal({
        code: "harness_credential_unavailable",
        message: `The ${providerId} account this Attempt was admitted with is no longer connected.`,
      })
    if (credential.type === "api_key") return { credential: credential.key }
    const now = yield* Clock.currentTimeMillis
    if (credential.expires !== undefined && credential.expires <= now)
      return yield* new HarnessHeldCredentialRefusal({
        code: "harness_credential_expired",
        message: `The ${providerId} sign-in this Attempt was admitted with has expired. Sign in again, then retry.`,
      })
    return { credential: credential.access }
  })
}
