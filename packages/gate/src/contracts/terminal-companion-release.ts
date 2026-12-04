export const TUI_CREDENTIAL_SCHEMA_VERSION = "outer.tui-credential-partition.v1"
export const TUI_COMPATIBILITY_POLICY_VERSION =
  "outer.tui-compatibility-policy.v1"
export const TUI_LOCAL_SCHEMA_ID = "outer.tui-local-schema"
export const TUI_LOCAL_SCHEMA_GENERATION = 1
export const TUI_CURRENT_LOCAL_SCHEMA_VERSION =
  `${TUI_LOCAL_SCHEMA_ID}.v${TUI_LOCAL_SCHEMA_GENERATION}` as const
export const TUI_GATEWAY_SUPERVISOR_CONTRACT_VERSION = "outer.gateway-host.v1"
