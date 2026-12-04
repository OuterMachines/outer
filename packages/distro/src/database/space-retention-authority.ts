const preparedAuthorityOperation = `operation.participant_id = 'core.execution-authority' AND operation.status = 'prepared'
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND json_extract(job.request_json, '$.schemaVersion') = 'retention-job-plan.v1'
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))`

function spaceRetentionErasureAuthorized(spaceId: string) {
  return `(EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.id = job.space_id
    WHERE space.id = ${spaceId}
      AND space.owner_principal_kind = 'context_identity'
      AND space.owner_principal_id = job.person_id
      AND job.status = 'deleting' AND job.scope_kind = 'space' AND job.trigger = 'space_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'space'
      AND json_extract(job.request_json, '$.scope.spaceId') = space.id
      AND json_extract(job.request_json, '$.dataClass') = 'space_delete'
      AND ${preparedAuthorityOperation}
  ) OR EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_user_spaces space ON space.owner_principal_kind = 'context_identity' AND space.owner_principal_id = job.person_id
    WHERE space.id = ${spaceId}
      AND job.status = 'deleting' AND job.scope_kind = 'user' AND job.trigger = 'user_delete'
      AND json_extract(job.request_json, '$.scope.kind') = 'user'
      AND json_extract(job.request_json, '$.scope.personId') = job.person_id
      AND json_extract(job.request_json, '$.dataClass') = 'user_delete'
      AND ${preparedAuthorityOperation}
  ))`
}

export function spaceTableRetentionErasureAuthorized(tableName: string) {
  switch (tableName) {
    case "outer_space_membership_revisions":
      return spaceRetentionErasureAuthorized("OLD.space_id")
    case "outer_space_registration_revisions":
      return spaceRetentionErasureAuthorized("OLD.destination_space_id")
    default:
      return undefined
  }
}
