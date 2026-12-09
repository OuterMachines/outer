import type { GatewayAuth } from "@outer/gate"

export function outerAuth(): GatewayAuth[] {
  return [
    {
      id: "auth:admin-user",
      displayName: "Admin User",
      scopes: ["user.admin"],
    },
    {
      id: "auth:app-pairing",
      displayName: "App Pairing",
      scopes: ["apps.pair", "apps.approve"],
    },
  ]
}
