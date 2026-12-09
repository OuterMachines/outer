import {
  type AuthorityNames,
  createInstanceTrustAuthorities,
  createTrustAuthority,
  type KeptTrustAuthority,
  restoreTrustAuthority,
} from "@outermachines/visor/swap/trust-authority"

const OUTER_AUTHORITY_NAMES: AuthorityNames = {
  organization: "Outer cell egress broker",
  commonNamePrefix: "outer-cell-broker",
}

export const createCellTrustAuthority = (input: {
  readonly launchId: string
}) =>
  createTrustAuthority({
    launchId: input.launchId,
    names: OUTER_AUTHORITY_NAMES,
  })

export const restoreCellTrustAuthority = (kept: KeptTrustAuthority) =>
  restoreTrustAuthority(kept, OUTER_AUTHORITY_NAMES)

export const createInstanceCellTrustAuthorities = (input: {
  readonly instanceId: string
}) =>
  createInstanceTrustAuthorities({
    instanceId: input.instanceId,
    names: OUTER_AUTHORITY_NAMES,
  })
