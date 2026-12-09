-- Custom SQL migration file, put your code below! ----> statement-breakpoint
DROP TRIGGER `outer_root_responsibility_graph_revisions_immutable_delete`;--> statement-breakpoint
CREATE TRIGGER outer_root_responsibility_graph_revisions_immutable_delete BEFORE DELETE ON outer_root_responsibility_graph_revisions WHEN NOT ((EXISTS (SELECT 1 FROM outer_root_retention_erasure_admissions admission WHERE admission.root_id = OLD.root_id AND EXISTS (
    SELECT 1 FROM outer_retention_jobs job
    JOIN outer_retention_participant_operations operation ON operation.job_id = job.job_id
    JOIN outer_tasks root ON root.task_id = admission.root_id AND root.root_id = root.task_id
    WHERE job.job_id = admission.job_id AND job.status = 'deleting'
      AND operation.participant_id = 'core.execution-authority'
      AND operation.participant_id = admission.participant_id AND operation.status = 'prepared'
      AND operation.idempotency_key = admission.operation_idempotency_key
      AND json_extract(operation.state_json, '$.schemaVersion') = 'core-retention-participant-operation.v1'
      AND json_extract(operation.state_json, '$.status') = 'prepared'
      AND json_extract(operation.state_json, '$.idempotencyKey') = operation.idempotency_key
      AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.requiredParticipants') participant WHERE json_extract(participant.value, '$.participantId') = operation.participant_id AND operation.idempotency_key = job.idempotency_key || ':' || operation.participant_id || ':' || json_extract(participant.value, '$.participantVersion'))
      AND job.idempotency_key = admission.job_idempotency_key
      AND job.person_id = admission.person_id
      AND (root.person_id = job.person_id OR (json_extract(job.request_json, '$.dataClass') = 'space_delete' AND json_extract(job.request_json, '$.scope.kind') = 'space'))
      AND job.space_id = admission.space_id
      AND (root.space_id = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND job.policy_hash = admission.policy_hash
      AND job.inventory_watermark = admission.inventory_watermark
      AND (json_extract(job.request_json, '$.scope.spaceId') = job.space_id OR json_extract(job.request_json, '$.scope.kind') = 'user')
      AND json_extract(job.request_json, '$.inventoryWatermark') = job.inventory_watermark
      AND json_extract(job.request_json, '$.dataClass') IN ('terminal_task', 'space_delete', 'task_delete', 'user_delete')
      AND (
        (json_extract(job.request_json, '$.scope.kind') = 'root' AND json_extract(job.request_json, '$.scope.rootId') = root.root_id)
        OR (json_extract(job.request_json, '$.scope.kind') = 'task_set' AND EXISTS (SELECT 1 FROM json_each(job.request_json, '$.scope.rootIds') selected WHERE selected.value = root.root_id))
        OR json_extract(job.request_json, '$.scope.kind') = 'space'
        OR (json_extract(job.request_json, '$.scope.kind') = 'user' AND json_extract(job.request_json, '$.scope.personId') = job.person_id)
      )
  )) OR EXISTS (SELECT 1 FROM outer_records purge JOIN outer_tasks purged ON purged.task_id = OLD.root_id AND purged.root_id = purged.task_id WHERE purge.scope_kind = 'space' AND purge.scope_identity_id = purged.space_id AND purge.record_family = 'conversation' AND purge.record_schema_version IN ('task.purged.v1') AND purge.record_ref = OLD.root_id)) OR (EXISTS (SELECT 1 FROM outer_records aside WHERE aside.record_ref = OLD.root_id AND aside.scope_kind = 'space' AND aside.record_family = 'conversation' AND aside.record_schema_version IN ('task.graph-revised.v1') AND aside.state = 'set_aside' AND json_extract(aside.record_json, '$.body.value.value.revision.revisionId') = OLD.revision_id AND json_extract(aside.record_json, '$.body.value.value.revision.contentAddress') = OLD.content_address) AND NOT EXISTS (SELECT 1 FROM outer_records kept WHERE kept.record_ref = OLD.root_id AND kept.scope_kind = 'space' AND kept.record_family = 'conversation' AND kept.record_schema_version IN ('task.graph-revised.v1') AND kept.state <> 'set_aside' AND json_extract(kept.record_json, '$.body.value.value.revision.revisionId') = OLD.revision_id AND json_extract(kept.record_json, '$.body.value.value.revision.contentAddress') = OLD.content_address))) BEGIN SELECT RAISE(ABORT, 'root Task authority history is immutable'); END;
