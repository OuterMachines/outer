import {
  normalizeToolProgramFailure,
  type ToolProgramBridgeExtension,
  ToolProgramBridgeExtensionDescriptor,
  type ToolProgramBridgeRegistryServiceApi,
} from "@outer/services/execution-surface"
import { Effect, Schema } from "effect"

const RESERVED_BRIDGE_ROOTS = new Set([
  "globalThis",
  "tools",
  "place",
  "folder",
  "volume",
  "model",
  "account",
  "wait",
  "cancel",
  "work",
  "console",
  "fetch",
  "process",
  "setTimeout",
  "clearTimeout",
])

export function makeInMemoryToolProgramBridgeRegistry(): ToolProgramBridgeRegistryServiceApi {
  const extensions = new Map<string, ToolProgramBridgeExtension>()

  return {
    register: (extension) =>
      Effect.gen(function* () {
        const descriptor = yield* Schema.decodeUnknownEffect(
          ToolProgramBridgeExtensionDescriptor,
        )(extension.descriptor).pipe(
          Effect.mapError(() =>
            normalizeToolProgramFailure({ source: "invalid_tool_input" }),
          ),
        )
        const [guestRoot] = descriptor.guestPath.split(".")
        if (
          guestRoot === undefined ||
          RESERVED_BRIDGE_ROOTS.has(guestRoot) ||
          extensions.has(descriptor.guestPath)
        ) {
          yield* Effect.fail(
            normalizeToolProgramFailure({ source: "invalid_tool_input" }),
          )
        }
        extensions.set(descriptor.guestPath, {
          descriptor,
          handler: extension.handler,
        })
      }),
    list: () => Effect.succeed([...extensions.values()]),
  }
}
