import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import type { WorkspaceFolderAccess } from "@outer/gate/contracts/space-folders"
import { Effect, Option, Schema, type Scope } from "effect"
import {
  type MintRepositoryRouteGrantInput,
  type RepositoryRouteDestination,
  type RepositoryRouteGrant,
  type RepositoryRouteGrantError,
  RepositoryRouteGrantRepository,
  type RepositoryRouteLaunchBinding,
  type RepositoryRouteOperation,
} from "#outer/egress/repository-route-grant"

/**
 * Space repository Folder route-grant minting (architecture section 5.5/5.8).
 *
 * A Space repository Folder that carries a credential binding and an HTTPS
 * remote yields exactly one route grant per Attempt cell launch: the canonical
 * repository destination, the operations its workspace access admits, the
 * resolved credential reference and version, and the launch expiry. The cell
 * egress broker consumes the grants through `listActiveForLaunch`, and the
 * launch scope revokes them on release so nothing outlives the cell.
 *
 * Folders without a credential binding, with an SSH or file remote, or whose
 * remote embeds userinfo mint nothing: the broker cannot carry them and the
 * plan records the reason instead of guessing.
 */

export type RepositoryRouteGrantLaunchFolder = {
  readonly folderId: string
  readonly sourceBinding?: MintRepositoryRouteGrantInput["sourceBinding"]
  /** The registered remote, e.g. `https://github.com/octo/repo.git`. */
  readonly remote: string
  readonly access: WorkspaceFolderAccess
  /** The Folder credential resolved to its host-only reference, or null when unbound. */
  readonly credential: MintRepositoryRouteGrantInput["credential"] | null
}

export type RepositoryRouteGrantPlanSkip = {
  readonly folderId: string
  readonly reason:
    | "no_credential_binding"
    | "unsupported_remote_scheme"
    | "remote_embeds_userinfo"
    | "remote_path_not_repository"
}

type RepositoryRouteGrantPlan = {
  readonly mints: ReadonlyArray<MintRepositoryRouteGrantInput>
  readonly skipped: ReadonlyArray<RepositoryRouteGrantPlanSkip>
}

export type RepositoryRouteAccountHost = {
  readonly host: string
  readonly operations: ReadonlyArray<RepositoryRouteOperation>
  readonly credential: MintRepositoryRouteGrantInput["credential"]
}

type PlanRepositoryRouteGrantsInput = {
  readonly binding: RepositoryRouteLaunchBinding
  readonly spaceId: string
  readonly personId: string
  readonly taskId: string
  readonly folders: ReadonlyArray<RepositoryRouteGrantLaunchFolder>
  readonly accountHosts?: ReadonlyArray<RepositoryRouteAccountHost>
  readonly expiresAt: string
  readonly issuedAt?: string
  readonly limits?: MintRepositoryRouteGrantInput["limits"]
}

const ACCOUNT_HOST_MAXIMUM_USES = 1024

const LOOPBACK_OR_PRIVATE_HOST =
  /^(?:localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|\[::1\]|.+\.local|.+\.internal)$/u

const RemoteDescriptorFieldSchema = Schema.Struct({
  remote: Schema.String.check(Schema.isMinLength(1)),
})
const decodeRemoteDescriptorField = Schema.decodeUnknownOption(
  RemoteDescriptorFieldSchema,
)

/** Reads the conventional `remote` registration field from a Folder descriptor. */
export function repositoryRemoteFromDescriptor(descriptor: GatewayJsonValue) {
  return Option.match(decodeRemoteDescriptorField(descriptor), {
    onNone: () => null,
    onSome: (fields) => fields.remote,
  })
}

export function repositoryRouteOperationsForAccess(
  access: WorkspaceFolderAccess,
): ReadonlyArray<RepositoryRouteOperation> {
  return access === "read_write"
    ? ["git_fetch", "git_push", "api_read", "api_write"]
    : ["git_fetch", "api_read"]
}

/**
 * Canonicalizes an HTTPS remote into the broker's destination shape. Returns
 * the skip reason when the broker cannot carry the remote.
 */
function repositoryRouteDestinationFromRemote(
  remote: string,
):
  | { readonly destination: RepositoryRouteDestination }
  | { readonly skip: RepositoryRouteGrantPlanSkip["reason"] } {
  let url: URL
  try {
    url = new URL(remote)
  } catch {
    return { skip: "unsupported_remote_scheme" }
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { skip: "unsupported_remote_scheme" }
  }
  if (url.username !== "" || url.password !== "") {
    return { skip: "remote_embeds_userinfo" }
  }
  const scheme = url.protocol === "https:" ? "https" : "http"
  const path = url.pathname.replace(/\/+$/u, "")
  if (path === "" || url.search !== "" || url.hash !== "") {
    return { skip: "remote_path_not_repository" }
  }
  const hostname = url.hostname.toLowerCase()
  return {
    destination: {
      scheme,
      hostname,
      port:
        url.port === "" ? (scheme === "https" ? 443 : 80) : Number(url.port),
      path,
      destinationClass: LOOPBACK_OR_PRIVATE_HOST.test(hostname)
        ? "internal"
        : "public",
    },
  }
}

function withLimits(
  mint: MintRepositoryRouteGrantInput,
  limits: MintRepositoryRouteGrantInput["limits"],
): MintRepositoryRouteGrantInput {
  return limits === undefined ? mint : { ...mint, limits }
}

function planRepositoryRouteGrants(
  input: PlanRepositoryRouteGrantsInput,
): RepositoryRouteGrantPlan {
  const mints: MintRepositoryRouteGrantInput[] = []
  const skipped: RepositoryRouteGrantPlanSkip[] = []
  for (const folder of input.folders) {
    if (folder.credential === null) {
      skipped.push({
        folderId: folder.folderId,
        reason: "no_credential_binding",
      })
      continue
    }
    const resolved = repositoryRouteDestinationFromRemote(folder.remote)
    if ("skip" in resolved) {
      skipped.push({ folderId: folder.folderId, reason: resolved.skip })
      continue
    }
    const mint: MintRepositoryRouteGrantInput = {
      spaceId: input.spaceId,
      personId: input.personId,
      taskId: input.taskId,
      attemptId: input.binding.attemptId,
      egressAttemptId: input.binding.egressAttemptId,
      cellId: input.binding.cellId,
      repository: resolved.destination,
      operations: repositoryRouteOperationsForAccess(folder.access),
      credential: folder.credential,
      sourceBinding: folder.sourceBinding,
      expiresAt: input.expiresAt,
    }
    mints.push(
      input.issuedAt === undefined
        ? withLimits(mint, input.limits)
        : withLimits({ ...mint, issuedAt: input.issuedAt }, input.limits),
    )
  }
  for (const account of input.accountHosts ?? []) {
    const mint: MintRepositoryRouteGrantInput = {
      spaceId: input.spaceId,
      personId: input.personId,
      taskId: input.taskId,
      attemptId: input.binding.attemptId,
      egressAttemptId: input.binding.egressAttemptId,
      cellId: input.binding.cellId,
      repository: {
        scheme: "https",
        hostname: account.host,
        port: 443,
        path: null,
        destinationClass: LOOPBACK_OR_PRIVATE_HOST.test(account.host)
          ? "internal"
          : "public",
      },
      operations: account.operations,
      credential: account.credential,
      limits: { maximumUses: ACCOUNT_HOST_MAXIMUM_USES, ...input.limits },
      expiresAt: input.expiresAt,
    }
    mints.push(
      input.issuedAt === undefined
        ? mint
        : { ...mint, issuedAt: input.issuedAt },
    )
  }
  return { mints, skipped }
}

type MintRepositoryRouteGrantsForLaunchResult = {
  readonly grants: ReadonlyArray<RepositoryRouteGrant>
  readonly skipped: ReadonlyArray<RepositoryRouteGrantPlanSkip>
}

/**
 * Mints the planned grants for one cell launch and revokes every grant bound
 * to that launch when the enclosing scope closes, so a released or crashed
 * cell leaves no live route behind.
 */
export function mintRepositoryRouteGrantsForLaunch(
  input: PlanRepositoryRouteGrantsInput,
): Effect.Effect<
  MintRepositoryRouteGrantsForLaunchResult,
  RepositoryRouteGrantError,
  RepositoryRouteGrantRepository | Scope.Scope
> {
  return Effect.gen(function* () {
    const routes = yield* RepositoryRouteGrantRepository
    const plan = planRepositoryRouteGrants(input)
    yield* Effect.addFinalizer(() =>
      routes.revokeForLaunch(input.binding).pipe(Effect.asVoid),
    )
    const grants = yield* Effect.forEach(plan.mints, (mint) =>
      routes.mint(mint),
    )
    return { grants, skipped: plan.skipped }
  })
}
