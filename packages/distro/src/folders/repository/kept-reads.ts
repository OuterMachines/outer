import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { FolderSpaceRegistration } from "@outer/gate/contracts/space"
import { tableReadFamily } from "#outer/database/table-read-cache"
import type {
  outerRootFolderScopeRevisions,
  outerSpaceFolderRestrictions,
  outerTaskFolderBindings,
  outerSpaceFolderCredentialBindings,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"

type FolderRow = typeof outerSpaceFolders.$inferSelect
type VersionRow = typeof outerSpaceFolderVersions.$inferSelect

export const keptFolderRecordRows = tableReadFamily<FolderRow | null>(1024)

export const keptFolderRows = tableReadFamily<FolderRow | null>(256)

export const keptCredentialBindings =
  tableReadFamily<
    ReadonlyArray<typeof outerSpaceFolderCredentialBindings.$inferSelect>
  >(1024)

export const keptPendingRegistrations = tableReadFamily<boolean>(1024)

export const keptVersionRows = tableReadFamily<ReadonlyArray<VersionRow>>(2048)

export const keptVersionRow = tableReadFamily<VersionRow | null>(2048)

export const keptHeadRows = tableReadFamily<VersionRow | null>(1024)

export const keptFinalizing = tableReadFamily<boolean>(2048)

export const keptScopeRevisions = tableReadFamily<
  typeof outerRootFolderScopeRevisions.$inferSelect | null
>(256)

export const keptWriterLeases = tableReadFamily<boolean>(512)

export const keptCustodies = tableReadFamily<{
  readonly custodyId: string
  readonly kindId: string
  readonly providerId: string
} | null>(512)

export const keptRestrictions =
  tableReadFamily<
    ReadonlyArray<
      Pick<
        typeof outerSpaceFolderRestrictions.$inferSelect,
        "spaceId" | "subjectKind" | "subjectKey"
      >
    >
  >(512)

export const keptTaskBindings =
  tableReadFamily<ReadonlyArray<typeof outerTaskFolderBindings.$inferSelect>>(
    1024,
  )

export const keptActiveFolders = tableReadFamily<ReadonlyArray<FolderRow>>(64)

export const keptRegistrations = tableReadFamily<FolderSpaceRegistration>(512)

export const keptFolderOwners = tableReadFamily<OwnerPrincipalRef>(1024)
