import {
  PAGED_VOLUME_SERVICE,
  TOOL_JOB_SERVICE,
} from "@outer/gate/contracts/lead-computer-services"
import {
  JobFolderPeerReplySchema,
  type JobFolderPeerRequest,
} from "@outer/gate/contracts/space-resources/folder-peer"
import { Duration, Effect, Schema } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  type JobFileCall,
  fileIdentityFailure,
  fileReview,
  fileWait,
} from "#outer/folders/job-file-identity"

export function askJobFolder(
  input: JobFileCall,
  key: string,
  computerId: string,
  action: JobFolderPeerRequest["action"],
) {
  return Effect.gen(function* () {
    const read =
      action.kind === "piece" ||
      action.kind === "input" ||
      action.kind === "status"
    const value: JobFolderPeerRequest = {
      schemaVersion: "outer.folder-stage.v1",
      request: input.request,
      evidence: input.evidence,
      key,
      action,
    }
    const tool = input.request.job.workload.kind === "tool"
    const result = yield* askComputerService({
      personId: input.actor.contextIdentityId,
      computerId,
      computerName: computerId,
      service: tool ? TOOL_JOB_SERVICE : PAGED_VOLUME_SERVICE,
      name: tool ? "tool-folder-stage.request" : "folder-stage.request",
      lane: read && action.kind !== "status" ? "bulk" : "calls",
      value,
      within: Duration.seconds(read ? 30 : 120),
      what: "Checking a declared job’s Folder transfer",
      cannot: "reach the verified Folder service",
      changes: !read,
    }).pipe(
      Effect.mapError((error) =>
        error.older
          ? jobFailure(
              "unsupported",
              "Update this computer to transfer job files.",
            )
          : error.reached === "unknown" && !read
            ? fileReview()
            : fileWait(),
      ),
    )
    const reply = yield* Schema.decodeUnknownEffect(JobFolderPeerReplySchema, {
      onExcessProperty: "error",
    })(result).pipe(
      Effect.mapError(() =>
        fileIdentityFailure(
          "The Folder host returned an incompatible transfer result.",
        ),
      ),
    )
    if (reply.kind === "refused") return yield* Effect.fail(reply.error)
    return reply
  })
}
