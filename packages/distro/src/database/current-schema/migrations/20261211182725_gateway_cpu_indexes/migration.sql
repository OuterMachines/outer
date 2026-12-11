CREATE INDEX `outer_command_outbox_kind_target_idx` ON `outer_command_outbox` (`kind`,`target`);--> statement-breakpoint
CREATE INDEX `outer_app_connections_token_idx` ON `outer_app_connections` (`token`);--> statement-breakpoint
CREATE INDEX `outer_app_connections_person_idx` ON `outer_app_connections` (`person_id`);--> statement-breakpoint
CREATE INDEX `outer_fleet_local_sessions_slot_status_idx` ON `outer_fleet_local_sessions` (`slot_key`,`status`);--> statement-breakpoint
CREATE INDEX `outer_fleet_local_sessions_slot_source_generation_idx` ON `outer_fleet_local_sessions` (`slot_key`,`source_generation`);--> statement-breakpoint
CREATE INDEX `outer_fleet_local_sessions_disposed_idx` ON `outer_fleet_local_sessions` (`status`,`disposed_at`);--> statement-breakpoint
CREATE INDEX `outer_space_mounts_space_idx` ON `outer_space_mounts` (`space_id`);--> statement-breakpoint
CREATE INDEX `outer_runtime_events_person_sequence_idx` ON `outer_runtime_events` (`person_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `outer_task_resource_ledger_task_created_idx` ON `outer_task_resource_ledger` (`task_id`,`created_at`,`entry_id`);--> statement-breakpoint
CREATE INDEX `outer_task_resource_ledger_reservation_idx` ON `outer_task_resource_ledger` (`reservation_ref`);--> statement-breakpoint
CREATE INDEX `outer_workspace_access_grants_person_status_space_idx` ON `outer_workspace_access_grants` (`person_id`,`status`,`space_id`);--> statement-breakpoint
CREATE INDEX `outer_workspace_access_grants_status_space_idx` ON `outer_workspace_access_grants` (`status`,`space_id`);