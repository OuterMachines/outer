import { BunRuntime } from "@effect/platform-bun"
import { Data, Effect } from "effect"
import { GATEWAY_ROUTER } from "#outer/gateway/http/gateway-route-table"

class GatewayRouterIncomplete extends Data.TaggedError(
  "GatewayRouterIncomplete",
)<{ readonly issues: ReadonlyArray<string> }> {}

const program = Effect.gen(function* () {
  if (GATEWAY_ROUTER.issues.length > 0)
    return yield* new GatewayRouterIncomplete({
      issues: GATEWAY_ROUTER.issues,
    })
  const operations = GATEWAY_ROUTER.routes.filter(
    (route) => route.target.kind === "operation",
  ).length
  return yield* Effect.log(
    `Gateway router serves ${operations} operations and ${GATEWAY_ROUTER.routes.length - operations} non-API routes, each with one handler.`,
  )
})

BunRuntime.runMain(
  program.pipe(
    Effect.catchTag("GatewayRouterIncomplete", (incomplete) =>
      Effect.sync(() => {
        process.stderr.write(
          `Gateway router check failed:\n${incomplete.issues
            .map((issue) => `- ${issue}`)
            .join("\n")}\n`,
        )
        process.exitCode = 1
      }),
    ),
  ),
)
