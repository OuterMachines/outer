import {
  AppUploadValidatedReferencesSchema,
  type AppTurnInput,
  type AppUploadReference,
} from "@outer/gate/contracts/apps"
import { Effect, Schema } from "effect"
import type { HttpServerResponse } from "effect/http"
import type { PairedAppAuthority } from "#outer/apps/paired-app-intake"
import { FleetSeatMutationSchema } from "#outer/fleet/seat-mutation-contract"
import {
  badRequest,
  notFound,
  refusal,
  type RefusalStatus,
  unauthorized,
} from "#outer/gateway/http/responses"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"
import {
  dispatchPairedSeatMutation,
  pairedSeatMutationActor,
} from "#outer/gateway/http/routes/public-apps/seat-mutation"
import { pairedUploadAuthorityFromContext } from "#outer/gateway/http/routes/public-apps/uploads"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

type PairedUploadReferenceResolution =
  | {
      readonly kind: "validated"
      readonly references: ReadonlyArray<AppUploadReference>
    }
  | {
      readonly kind: "refused"
      readonly response: HttpServerResponse.HttpServerResponse
    }

const custodianRefusal = (
  context: GatewayRouteContext,
  code: string,
  message: string,
  status: RefusalStatus,
): PairedUploadReferenceResolution => ({
  kind: "refused",
  response: refusal(context.request, context.options, {
    status,
    code,
    message,
  }),
})

export const resolvePairedUploadReferences = (input: {
  readonly context: GatewayRouteContext
  readonly authority: PairedAppAuthority
  readonly input: AppTurnInput
}) =>
  Effect.gen(function* () {
    const { context } = input
    const references = input.input.uploadReferences ?? []
    if (references.length === 0)
      return {
        kind: "validated",
        references: [],
      } satisfies PairedUploadReferenceResolution
    const uploadAuthority = yield* pairedUploadAuthorityFromContext(context)
    const actor =
      uploadAuthority === null
        ? null
        : pairedSeatMutationActor({
            auth: context.auth,
            owner: input.authority.ownerPrincipal,
            upload: uploadAuthority,
          })
    if (uploadAuthority === null || actor === null)
      return {
        kind: "refused",
        response: unauthorized(
          context.request,
          context.options,
          "Upload references require an active app bearer token",
        ),
      } satisfies PairedUploadReferenceResolution
    const mutation = yield* Schema.decodeUnknownEffect(
      FleetSeatMutationSchema,
      {
        onExcessProperty: "error",
      },
    )({ family: "upload", action: "validate", input: input.input }).pipe(
      Effect.option,
    )
    if (mutation._tag === "None")
      return {
        kind: "refused",
        response: badRequest(
          context.request,
          context.options,
          "Upload references require one exact paired-app turn",
        ),
      } satisfies PairedUploadReferenceResolution
    const outcome = yield* dispatchPairedSeatMutation({
      context,
      owner: input.authority.ownerPrincipal,
      mutation: mutation.value,
      actor,
    })
    if (outcome.kind === "refused")
      return outcome.code === "wrong_target"
        ? ({
            kind: "refused",
            response: notFound(
              context.request,
              context.options,
              "Upload reference is unavailable",
            ),
          } satisfies PairedUploadReferenceResolution)
        : ({
            kind: "refused",
            response: outcome.response,
          } satisfies PairedUploadReferenceResolution)
    const validated = yield* Schema.decodeUnknownEffect(
      AppUploadValidatedReferencesSchema,
      { onExcessProperty: "error" },
    )(outcome.representation).pipe(Effect.option)
    if (validated._tag === "None")
      return custodianRefusal(
        context,
        "custodian_unavailable",
        "The upload custodian returned no canonical upload references.",
        503,
      )
    const computer = yield* (yield* LocalComputerIdentity).current()
    if (validated.value.custodian.computerId !== computer.computerId)
      return custodianRefusal(
        context,
        "wrong_custodian",
        "The local upload store is not the authorized custodian for these references.",
        409,
      )
    const returned = validated.value.references.map(
      ({ reference }) => reference,
    )
    if (
      returned.length !== references.length ||
      returned.some((reference, index) => reference !== references[index])
    )
      return custodianRefusal(
        context,
        "wrong_custodian",
        "The upload custodian did not return the exact requested upload references.",
        409,
      )
    return {
      kind: "validated",
      references: validated.value.references,
    } satisfies PairedUploadReferenceResolution
  })
