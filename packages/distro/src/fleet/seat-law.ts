import { journalRecordSchemaVersion } from "@outer/gate/contracts/journal"
import type { SeatHandoffCommand } from "@outer/gate/contracts/journal-command-kinds"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceLawRecord } from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  FOLDER_HEAD_ADVANCED,
  FOLDER_KIND_VERSION,
} from "#outer/folders/folder-entry"
import { FLEET_SEAT_TRANSITION_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-seat"
import { SEAT_CANDIDATE_RULE_EXPIRES_AT } from "#outer/spaces/space-fleet-rules"

export const seatAuthoredFamily = {
  folder: {
    recordFamily: "folder",
    recordSchemaVersion: journalRecordSchemaVersion(
      FOLDER_HEAD_ADVANCED,
      FOLDER_KIND_VERSION,
    ),
    label: "Folder head",
  },
  task: {
    recordFamily: "seat",
    recordSchemaVersion: FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
    label: "Task",
  },
} as const

export function lawEntitles(input: {
  readonly family: SeatHandoffCommand["family"]
  readonly law: SpaceLawRecord
  readonly computerId: string
  readonly owner: OwnerPrincipalRef
  readonly at: string
}) {
  const authored = seatAuthoredFamily[input.family]
  return input.law.replication.some(
    (rule) =>
      rule.subject.computer.computerId === input.computerId &&
      canonicalJson(rule.subject.owner) === canonicalJson(input.owner) &&
      rule.recordFamily === authored.recordFamily &&
      rule.recordSchemaVersion === authored.recordSchemaVersion &&
      rule.actions.includes("author") &&
      rule.actions.includes("read") &&
      rule.expiresAt === SEAT_CANDIDATE_RULE_EXPIRES_AT,
  )
}
