import { HarnessReconnectRequiredMetadataSchema } from "@outer/processor/harness-runtime"
import type { ProcessorAttemptOutput } from "@outer/services/processor"
import { Effect, Schema } from "effect"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"

const asksToReconnect = Schema.is(HarnessReconnectRequiredMetadataSchema)

export function requireHarnessReconnect(input: {
  readonly personId: string
  readonly actingPersonId: string
  readonly connectionId: string
  readonly credentialVersionId: string | undefined
  readonly processorResult: ProcessorAttemptOutput | undefined
}) {
  return Effect.gen(function* () {
    if (
      input.personId !== input.actingPersonId ||
      input.processorResult?.settlement.terminalOutcome !== "failed" ||
      !asksToReconnect(input.processorResult.metadata)
    )
      return false
    const credentials = yield* ProviderCredentialCatalog
    return yield* credentials
      .requireReconnect({
        personId: input.personId,
        connectionId: input.connectionId,
        credentialVersionId: input.credentialVersionId,
      })
      .pipe(
        Effect.catchTag("ProviderCredentialCatalogError", (cause) =>
          Effect.logWarning(
            `The account ${input.connectionId} could not be marked for reconnecting: ${cause.message}`,
          ).pipe(Effect.as(false)),
        ),
      )
  })
}
