import { computerOfflineAccess } from "#outer/gateway/http/routes/computer-pairing"
import { AppComputerCommandSchema } from "@outer/gate/contracts/app-management"
import { ComputerPairingService } from "@outer/gate/contracts/computer-pairing"
import { Effect, Option } from "effect"
import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import {
  leadOverviewFor,
  setLeadOrder,
} from "#outer/computers/computer-lead-order"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  forbidden,
  ok,
  readJsonBody,
  refusal,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { isComputerPairingError } from "#outer/computers/computer-pairing-service"

function computerRoute(context: GatewayRouteContext, command: boolean) {
  return Effect.gen(function* () {
    const service = yield* ComputerPairingService
    const overview = () =>
      Effect.gen(function* () {
        const local = yield* service.overview({
          syncFaultTasksAfter: command
            ? null
            : context.url.searchParams.get("syncFaultTasksAfter"),
          requestOrigin: context.url.origin,
        })
        const who = yield* service.whoAsks
        const lead = yield* leadOverviewFor(who, local.leadConnection)
        const result = Option.isSome(lead)
          ? { ...local, lead: lead.value }
          : local
        if (
          !isPersonalDevice(context.auth) ||
          !context.auth?.appScopes?.includes("spaces.read") ||
          !context.auth.appScopes.includes("folders.read") ||
          !context.auth.appScopes.includes("computers.read")
        )
          return result
        return { ...result, ...(yield* computerOfflineAccess(who.personId)) }
      })
    if (!command) return ok(context.request, context.options, yield* overview())
    const decoded = yield* decodeRequest(AppComputerCommandSchema, {
      onExcessProperty: "error",
    })(yield* readJsonBody(context.request))
    if (
      (decoded.action === "lead-order" ||
        decoded.action === "resync" ||
        decoded.action === "check") &&
      !isPersonalDevice(context.auth)
    )
      return forbidden(
        context.request,
        context.options,
        "This action requires a paired personal device approved for every Space.",
      )
    switch (decoded.action) {
      case "lead-order":
        yield* setLeadOrder(yield* service.whoAsks, decoded.input)
        break
      case "resync":
        yield* service.resync(decoded.input)
        break
      case "check":
        yield* service.checkOuter(decoded.input)
        break
      case "update":
        yield* service.updateOuter(decoded.input)
        break
      case "join":
        return ok(context.request, context.options, {
          kind: "joining",
          join: yield* service.join(decoded.input),
        })
      case "join-status":
        return ok(context.request, context.options, {
          kind: "join-status",
          join: yield* service.joinStatus(decoded.input),
        })
      case "remove":
        yield* service.remove(decoded.input)
        break
    }
    return ok(context.request, context.options, {
      kind: "updated",
      overview: yield* overview(),
    })
  }).pipe(
    Effect.catchIf(isComputerPairingError, (error) =>
      Effect.succeed(
        refusal(context.request, context.options, {
          status: error.code === "not_authorized" ? 403 : 409,
          code: error.code,
          message: error.message,
        }),
      ),
    ),
  )
}

export const publicAppComputerOperations = {
  "apps.computers.list": (input) => computerRoute(input, false),
  "apps.computers.change": (input) => computerRoute(input, true),
} satisfies GatewayOperationHandlers
