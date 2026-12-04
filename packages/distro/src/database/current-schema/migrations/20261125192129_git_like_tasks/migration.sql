CREATE TABLE `outer_execution_settle_requests` (
	`task_id` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`ends_standing` integer NOT NULL,
	`person_id` text,
	`requested_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outer_task_held_paths` (
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`mode` integer NOT NULL,
	`base_version_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`combined` integer NOT NULL,
	CONSTRAINT `outer_task_held_paths_pk` PRIMARY KEY(`task_id`, `folder_id`, `path`),
	CONSTRAINT "outer_task_held_paths_kind_check" CHECK("kind" IN ('file', 'removed'))
);
--> statement-breakpoint
CREATE TABLE `outer_task_path_reads` (
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`path` text NOT NULL,
	`version_id` text NOT NULL,
	`content_digest` text,
	`read_at` text NOT NULL,
	CONSTRAINT `outer_task_path_reads_pk` PRIMARY KEY(`task_id`, `folder_id`, `path`)
);
--> statement-breakpoint
CREATE TABLE `outer_task_waiting_merges` (
	`merge_id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`attempt_id` text,
	`copy_json` text NOT NULL,
	`options_json` text,
	`approval` integer NOT NULL,
	`reason` text NOT NULL,
	`requested_at` text NOT NULL,
	`told_at` text
);
--> statement-breakpoint
CREATE TABLE `outer_task_line_merges` (
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`version_id` text NOT NULL,
	`copy_id` text NOT NULL,
	`merged_at` text NOT NULL,
	CONSTRAINT `outer_task_line_merges_pk` PRIMARY KEY(`copy_id`, `version_id`)
);
--> statement-breakpoint
CREATE TABLE `outer_task_branch_versions` (
	`task_id` text NOT NULL,
	`number` integer NOT NULL,
	`folder_id` text NOT NULL,
	`version_id` text NOT NULL,
	`base_version_id` text NOT NULL,
	`kind` text NOT NULL,
	`note` text,
	`turn` integer,
	`made_at` text NOT NULL,
	`released_at` text,
	CONSTRAINT `outer_task_branch_versions_pk` PRIMARY KEY(`task_id`, `number`, `folder_id`),
	CONSTRAINT "outer_task_branch_versions_kind_check" CHECK("kind" IN ('saved', 'turn_end', 'merge', 'hand_over', 'before_restore'))
);
--> statement-breakpoint
CREATE TABLE `outer_task_branch_arrivals` (
	`arrival_id` text PRIMARY KEY NOT NULL,
	`parent_task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`child_task_id` text NOT NULL,
	`proposal_version_id` text NOT NULL,
	`base_version_id` text NOT NULL,
	`version_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outer_task_branch_landings` (
	`copy_id` text NOT NULL,
	`line` text NOT NULL,
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`version_id` text NOT NULL,
	`revision` text,
	`where_started` integer NOT NULL,
	`landed_at` text NOT NULL,
	CONSTRAINT `outer_task_branch_landings_pk` PRIMARY KEY(`copy_id`, `line`)
);
--> statement-breakpoint
ALTER TABLE `outer_execution_folder_uses` ADD `started_from` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_outer_execution_folder_uses` (
	`copy_id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`scope` text NOT NULL,
	`attempt_id` text,
	`computer_id` text NOT NULL,
	`path` text NOT NULL,
	`base_json` text NOT NULL,
	`sealed_version_id` text,
	`sealed_at` text,
	`created_at` text NOT NULL,
	`retired_at` text,
	`started_from` text,
	CONSTRAINT "outer_execution_folder_uses_scope_check" CHECK(("scope" = 'task' AND "attempt_id" IS NULL) OR ("scope" = 'attempt' AND "attempt_id" IS NOT NULL) OR ("scope" = 'held' AND "attempt_id" IS NULL)),
	CONSTRAINT "outer_execution_folder_uses_sealed_check" CHECK("sealed_version_id" IS NULL OR "sealed_at" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_outer_execution_folder_uses`(`copy_id`, `task_id`, `folder_id`, `scope`, `attempt_id`, `computer_id`, `path`, `base_json`, `sealed_version_id`, `sealed_at`, `created_at`, `retired_at`) SELECT `copy_id`, `task_id`, `folder_id`, `scope`, `attempt_id`, `computer_id`, `path`, `base_json`, `sealed_version_id`, `sealed_at`, `created_at`, `retired_at` FROM `outer_execution_folder_uses`;--> statement-breakpoint
DROP TABLE `outer_execution_folder_uses`;--> statement-breakpoint
ALTER TABLE `__new_outer_execution_folder_uses` RENAME TO `outer_execution_folder_uses`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `outer_execution_folder_uses_live_task_uidx` ON `outer_execution_folder_uses` (`task_id`,`folder_id`) WHERE "outer_execution_folder_uses"."retired_at" IS NULL AND "outer_execution_folder_uses"."scope" = 'task';--> statement-breakpoint
CREATE UNIQUE INDEX `outer_execution_folder_uses_live_held_uidx` ON `outer_execution_folder_uses` (`task_id`,`folder_id`) WHERE "outer_execution_folder_uses"."retired_at" IS NULL AND "outer_execution_folder_uses"."scope" = 'held';--> statement-breakpoint
CREATE UNIQUE INDEX `outer_execution_folder_uses_live_attempt_uidx` ON `outer_execution_folder_uses` (`task_id`,`folder_id`,`attempt_id`) WHERE "outer_execution_folder_uses"."retired_at" IS NULL AND "outer_execution_folder_uses"."attempt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `outer_execution_folder_uses_retired_idx` ON `outer_execution_folder_uses` (`computer_id`) WHERE "outer_execution_folder_uses"."retired_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `outer_task_waiting_merges_folder_uidx` ON `outer_task_waiting_merges` (`task_id`,`folder_id`);--> statement-breakpoint
CREATE INDEX `outer_task_line_merges_task_idx` ON `outer_task_line_merges` (`task_id`);--> statement-breakpoint
CREATE INDEX `outer_task_branch_versions_version_idx` ON `outer_task_branch_versions` (`version_id`);--> statement-breakpoint
CREATE INDEX `outer_task_branch_arrivals_parent_idx` ON `outer_task_branch_arrivals` (`parent_task_id`,`folder_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_task_branch_arrivals_proposal_uidx` ON `outer_task_branch_arrivals` (`parent_task_id`,`proposal_version_id`);--> statement-breakpoint
CREATE INDEX `outer_task_branch_landings_task_idx` ON `outer_task_branch_landings` (`task_id`);