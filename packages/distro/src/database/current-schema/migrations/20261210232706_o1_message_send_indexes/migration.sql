CREATE INDEX `outer_records_record_position_idx` ON `outer_records` (`scope_kind`,`scope_identity_id`,`record_family`,`record_schema_version`,`record_ref`,`position`);--> statement-breakpoint
CREATE INDEX `outer_records_scope_family_version_idx` ON `outer_records` (`scope_kind`,`scope_identity_id`,`record_family`,`record_schema_version`);--> statement-breakpoint
CREATE INDEX `outer_records_family_subject_position_idx` ON `outer_records` (`scope_kind`,`scope_identity_id`,`record_family`,`record_ref`,`position`);--> statement-breakpoint
CREATE INDEX `outer_records_destination_task_idx` ON `outer_records` (`scope_kind`,`scope_identity_id`,`record_family`,json_extract("record_json", '$.body.value.value.destination.taskId'),`position`) WHERE json_extract("record_json", '$.body.value.value.destination.taskId') IS NOT NULL;--> statement-breakpoint
CREATE INDEX `outer_admit_submission_commands_idempotency_idx` ON `outer_admit_submission_commands` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `outer_admission_receipts_task_idx` ON `outer_admission_receipts` (`task_id`);--> statement-breakpoint
CREATE INDEX `outer_admission_receipts_dedicated_task_idx` ON `outer_admission_receipts` (`dedicated_task_id`);--> statement-breakpoint
CREATE INDEX `outer_request_task_projection_held_updated_idx` ON `outer_request_task_projection` (`held_by_task_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `outer_request_task_projection_root_held_updated_idx` ON `outer_request_task_projection` (`root_id`,`held_by_task_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `outer_request_task_projection_space_held_updated_idx` ON `outer_request_task_projection` (`space_id`,`held_by_task_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `outer_tasks_fork_from_idx` ON `outer_tasks` (json_extract("fork_turns_json", '$.fromTaskId'),`created_at`,`task_id`) WHERE "outer_tasks"."task_id" = "outer_tasks"."root_id" AND json_extract("fork_turns_json", '$.fromTaskId') IS NOT NULL;