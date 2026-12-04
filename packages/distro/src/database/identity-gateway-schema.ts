import {
  currentSchemaModuleFromDrizzleTables,
  type CurrentSchemaModule,
} from "@outer/effect-drizzle-sqlite/current-schema"
import {
  outerCollectiveContexts,
  outerCollectiveGateways,
  outerCollectiveInvites,
  outerCollectiveMemberships,
  outerCollectivePolicies,
} from "#outer/database/collective-context-schema"
import {
  outerContextIdentities,
  outerIdentityLocationBindings,
  outerLocalAuthContextBindings,
  outerRemoteTransportCredentials,
} from "#outer/database/context-identity-schema"

const contextIdentityTables = {
  outerContextIdentities,
  outerLocalAuthContextBindings,
  outerIdentityLocationBindings,
  outerRemoteTransportCredentials,
} as const

const collectiveIdentityTables = {
  outerCollectiveContexts,
  outerCollectiveMemberships,
  outerCollectivePolicies,
  outerCollectiveGateways,
  outerCollectiveInvites,
} as const

const contextIdentityCurrentSchemaModule: CurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "identity.context",
    owner: "@outer/distro/identity",
    tables: Object.values(contextIdentityTables),
  })

const collectiveIdentityCurrentSchemaModule: CurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "identity.collective",
    owner: "@outer/distro/identity",
    tables: Object.values(collectiveIdentityTables),
  })

export const identityGatewayCurrentSchemaModules = [
  contextIdentityCurrentSchemaModule,
  collectiveIdentityCurrentSchemaModule,
] as const
