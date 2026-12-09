import {
  OUTER_ADDRESS_PREFIX,
  type OuterAddressValue,
  parseOuterAddress,
} from "@outer/gate/contracts/addresses"
import type { OuterClientRouteDirective } from "@outer/client/router-host"
import { Result } from "effect"
import {
  type AppRoute,
  createAppRoutePath,
  defaultAppRoute,
} from "@/shared/desktop-window"

/** Routes `outer://` links to desktop surfaces or the address-not-found page. */

type OuterDeepLink = AppRoute & {
  appPath: string
  trustedClientDisposition: OuterClientRouteDirective["disposition"]
}

const APP_DEEP_LINKS = new Set([
  "outer://app",
  // OAuth providers still return to this protocol URL after the launcher
  // surface was retired; treat it as an app-level entry into spaces.
  "outer://launcher",
])
const RETIRED_SESSION_ADDRESS_REASON =
  "Session addresses were retired; open the corresponding task or trace address instead."

function withAppPath(
  route: AppRoute,
  trustedClientDisposition: OuterDeepLink["trustedClientDisposition"],
): OuterDeepLink {
  return {
    ...route,
    appPath: createAppRoutePath(route),
    trustedClientDisposition,
  }
}

// Retired `sessions:` addresses fail closed at parse time
// (gate addresses contract rejects them), so no case is needed here.
function routeForAddress(address: string, value: OuterAddressValue): AppRoute {
  const spaceSlug: string = value.space
  switch (value.resource.kind) {
    case "space":
      return {
        kind: "space-home",
        spaceSlug,
      }
    case "lanes":
      return {
        kind: "address-not-found",
        address,
        reason: 'No desktop surface renders "lanes" resources yet.',
      }
    case "task":
    case "attempt":
    case "task_evidence":
    case "artifact":
    case "receipt":
    case "task_link":
      return {
        kind: "address-not-found",
        address,
        reason: `Task resource "${value.resource.taskId}" does not include its owning Task.`,
      }
    default:
      return {
        kind: "address-not-found",
        address,
        reason: `No desktop surface renders "${value.resource.kind}" resources yet.`,
      }
  }
}

function retiredSessionAddressReason(input: string) {
  try {
    const url = new URL(input)
    const [space, resourceKind, resourceId, ...rest] = url.pathname
      .split("/")
      .filter(Boolean)
    if (
      url.protocol === "outer:" &&
      url.hostname &&
      space &&
      resourceKind === "sessions" &&
      resourceId &&
      rest.length === 0
    ) {
      return RETIRED_SESSION_ADDRESS_REASON
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Resolves a raw `outer://` URL to the desktop window role it opens. Returns
 * `null` only for non-`outer://` schemes; every `outer://` string resolves —
 * invalid addresses resolve to the address-not-found surface with the
 * parser's structured reason.
 */
export function parseOuterDeepLink(rawUrl: string): OuterDeepLink | null {
  const input = rawUrl
  if (!input.startsWith(OUTER_ADDRESS_PREFIX)) {
    return null
  }

  if (APP_DEEP_LINKS.has(input)) {
    return withAppPath(defaultAppRoute(), {
      _tag: "replace-route",
      pathname: "/tasks",
      search: "",
    })
  }

  return Result.match(parseOuterAddress(input), {
    onSuccess: (value) => {
      const route = routeForAddress(input, value)
      return withAppPath(
        route,
        value.resource.kind === "space"
          ? {
              _tag: "replace-route",
              pathname: `/spaces/${value.space}`,
              search: "",
            }
          : {
              _tag: "refusal",
              reason: "unsupported-address",
              redacted: true,
            },
      )
    },
    onFailure: (error) => {
      const retiredReason = retiredSessionAddressReason(input)
      return withAppPath(
        {
          kind: "address-not-found",
          address: input,
          reason: retiredReason ?? error.message,
        },
        {
          _tag: "refusal",
          reason:
            retiredReason === undefined
              ? "malformed-location"
              : "retired-address",
          redacted: true,
        },
      )
    },
  })
}
