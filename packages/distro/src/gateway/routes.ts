import type { GatewayRouteContribution } from "@outer/gate"

export function outerRoutes(): GatewayRouteContribution[] {
  return [
    {
      id: "route:apps",
      scope: "internal",
      mountPath: "/gateway/v1/internal/apps",
    },
    {
      id: "route:spaces",
      scope: "internal",
      mountPath: "/gateway/v1/internal/spaces",
    },
    {
      id: "route:space-places",
      scope: "internal",
      mountPath: "/gateway/v1/internal/users/me/spaces/:spaceSlug/place",
    },
    {
      id: "route:installables",
      scope: "internal",
      mountPath: "/gateway/v1/internal/installables",
    },
    {
      id: "route:task",
      scope: "internal",
      mountPath: "/gateway/v1/internal/tasks",
    },
  ]
}
