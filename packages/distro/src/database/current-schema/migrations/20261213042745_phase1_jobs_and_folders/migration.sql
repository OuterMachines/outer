CREATE TABLE `outer_declared_jobs` (
	`side` text NOT NULL,
	`id` text NOT NULL,
	`person_id` text NOT NULL,
	`principal_kind` text DEFAULT 'context_identity' NOT NULL,
	`space_id` text NOT NULL,
	`task_id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`origin` text NOT NULL,
	`executor` text NOT NULL,
	`place_id` text NOT NULL,
	`request_digest` text NOT NULL,
	`request_json` text NOT NULL,
	`access_json` text NOT NULL,
	`start_entry` text,
	`started_at` integer,
	`actor_id` text,
	`state` text,
	`revision` integer NOT NULL,
	`receipt_json` text,
	`command_result_json` text,
	`physical_json` text,
	`canceled_at` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT `outer_declared_jobs_pk` PRIMARY KEY(`side`, `id`)
);
--> statement-breakpoint
CREATE TABLE `outer_task_job_folder_commits` (
	`commit_id` text NOT NULL,
	`side` text NOT NULL,
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`path` text NOT NULL,
	`alias` text NOT NULL,
	`output_key` text NOT NULL,
	`request_digest` text NOT NULL,
	`source_json` text NOT NULL,
	`accepted_json` text NOT NULL,
	`state` text NOT NULL,
	`change_id` text,
	`base_version_id` text,
	`merged_version_id` text,
	`updated_at` integer NOT NULL,
	CONSTRAINT `outer_task_job_folder_commits_pk` PRIMARY KEY(`side`, `commit_id`),
	CONSTRAINT "outer_task_job_folder_commits_state_check" CHECK(("side" = 'worker' AND "state" IN ('staged','released','abandoned')) OR ("side" = 'custodian' AND "state" IN ('accepted','task_change','published','conflict','abandoned'))),
	CONSTRAINT "outer_task_job_folder_commits_change_check" CHECK(("state" = 'task_change' AND "change_id" IS NOT NULL AND "base_version_id" IS NOT NULL) OR ("state" <> 'task_change' AND "change_id" IS NULL AND "base_version_id" IS NULL AND "merged_version_id" IS NULL))
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_outer_space_folders` (
	`folder_id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`family` text NOT NULL,
	`kind_id` text NOT NULL,
	`mention_handle` text NOT NULL,
	`display_name` text NOT NULL,
	`descriptor_json` text NOT NULL,
	`descriptor_schema_version` text NOT NULL,
	`provider_protocol_version` text NOT NULL,
	`provider_artifact_fingerprint` text NOT NULL,
	`provider_ref_format_version` text NOT NULL,
	`writer_policy` text NOT NULL,
	`boundary_requirement_json` text,
	`status` text NOT NULL,
	`generation` integer NOT NULL,
	`registered_by_json` text NOT NULL,
	`registration_receipt_id` text NOT NULL,
	`registered_at` text NOT NULL,
	`revocation_receipt_id` text,
	`revoked_at` text,
	`role` text,
	`authority_kind` text,
	`authority_computer_id` text,
	`remotes_json` text,
	CONSTRAINT `fk_outer_space_folders_space_id_outer_user_spaces_id_fk` FOREIGN KEY (`space_id`) REFERENCES `outer_user_spaces`(`id`) ON DELETE CASCADE,
	CONSTRAINT "outer_space_folders_family_check" CHECK("family" = 'materializable_file_tree' OR ("family" = 'volume' AND "kind_id" = 'outer.native.volume' AND "provider_protocol_version" = '16.0.0' AND "writer_policy" = 'optimistic_cas' AND "role" IS NULL)),
	CONSTRAINT "outer_space_folders_status_check" CHECK("status" IN ('active', 'revoked')),
	CONSTRAINT "outer_space_folders_writer_policy_check" CHECK("writer_policy" IN ('none', 'serial', 'optimistic_cas')),
	CONSTRAINT "outer_space_folders_generation_check" CHECK("generation" >= 0),
	CONSTRAINT "outer_space_folders_revocation_check" CHECK(("status" = 'active' AND "revoked_at" IS NULL AND "revocation_receipt_id" IS NULL) OR ("status" = 'revoked' AND "revoked_at" IS NOT NULL AND "revocation_receipt_id" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_outer_space_folders`(`folder_id`, `space_id`, `family`, `kind_id`, `mention_handle`, `display_name`, `descriptor_json`, `descriptor_schema_version`, `provider_protocol_version`, `provider_artifact_fingerprint`, `provider_ref_format_version`, `writer_policy`, `boundary_requirement_json`, `status`, `generation`, `registered_by_json`, `registration_receipt_id`, `registered_at`, `revocation_receipt_id`, `revoked_at`, `role`, `authority_kind`, `authority_computer_id`, `remotes_json`) SELECT `folder_id`, `space_id`, `family`, `kind_id`, `mention_handle`, `display_name`, `descriptor_json`, `descriptor_schema_version`, `provider_protocol_version`, `provider_artifact_fingerprint`, `provider_ref_format_version`, `writer_policy`, `boundary_requirement_json`, `status`, `generation`, `registered_by_json`, `registration_receipt_id`, `registered_at`, `revocation_receipt_id`, `revoked_at`, `role`, `authority_kind`, `authority_computer_id`, `remotes_json` FROM `outer_space_folders`;--> statement-breakpoint
DROP TABLE `outer_space_folders`;--> statement-breakpoint
ALTER TABLE `__new_outer_space_folders` RENAME TO `outer_space_folders`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `outer_space_folders_space_handle_idx` ON `outer_space_folders` (`space_id`,`mention_handle`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_space_folders_space_role_uidx` ON `outer_space_folders` (`space_id`,`role`) WHERE "outer_space_folders"."status" = 'active';--> statement-breakpoint
CREATE INDEX `outer_space_folders_space_status_idx` ON `outer_space_folders` (`space_id`,`status`,`kind_id`);--> statement-breakpoint
CREATE INDEX `outer_declared_jobs_owner_idx` ON `outer_declared_jobs` (`side`,`task_id`,`state`);--> statement-breakpoint
CREATE INDEX `outer_declared_jobs_state_idx` ON `outer_declared_jobs` (`side`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_declared_jobs_operation_idx` ON `outer_declared_jobs` (`side`,`principal_kind`,`person_id`,`space_id`,`task_id`,`attempt_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `outer_declared_jobs_task_idx` ON `outer_declared_jobs` (`principal_kind`,`person_id`,`task_id`);--> statement-breakpoint
CREATE INDEX `outer_task_job_folder_commits_target_idx` ON `outer_task_job_folder_commits` (`task_id`,`folder_id`,`path`);--> statement-breakpoint
CREATE TRIGGER outer_space_folders_delete_account_data_revision
AFTER DELETE ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;--> statement-breakpoint
CREATE TRIGGER outer_space_folders_insert_account_data_revision
AFTER INSERT ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;--> statement-breakpoint
CREATE TRIGGER outer_space_folders_update_account_data_revision
AFTER UPDATE ON outer_space_folders
BEGIN
  INSERT INTO outer_account_data_revisions (id, revision) VALUES (1, 1)
  ON CONFLICT (id) DO UPDATE SET revision = revision + 1;
END;
