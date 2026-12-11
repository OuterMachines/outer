CREATE TABLE `outer_handles` (
	`server_id` text NOT NULL,
	`handle_id` text NOT NULL,
	`plugin_id` text,
	`kind` text NOT NULL,
	`space_id` text NOT NULL,
	`person_id` text NOT NULL,
	`made_by_task_id` text NOT NULL,
	`restricted` integer NOT NULL,
	`location_kind` text NOT NULL,
	`place_key` text,
	`vm` text,
	`label` text,
	`mode` text,
	`argument` text,
	`list_tool` text,
	`wake_tool` text,
	`sharing` text NOT NULL,
	`destroy_when` text NOT NULL,
	`blocks_settle` integer NOT NULL,
	`metadata_json` text,
	`created_at_millis` integer NOT NULL,
	`ended_reason` text,
	`gone_at_millis` integer,
	CONSTRAINT `outer_handles_pk` PRIMARY KEY(`server_id`, `handle_id`),
	CONSTRAINT "outer_handles_location_kind_check" CHECK("location_kind" IN ('place', 'gateway')),
	CONSTRAINT "outer_handles_sharing_check" CHECK("sharing" IN ('exclusive', 'subtree', 'space_person', 'space')),
	CONSTRAINT "outer_handles_destroy_when_check" CHECK("destroy_when" IN ('owner_ended', 'no_holders', 'explicit'))
);
--> statement-breakpoint
CREATE TABLE `outer_handle_attachments` (
	`server_id` text NOT NULL,
	`handle_id` text NOT NULL,
	`task_id` text NOT NULL,
	`role` text NOT NULL,
	`inherit` text NOT NULL,
	`release_on` text NOT NULL,
	`attached_at_millis` integer NOT NULL,
	`used_at_millis` integer NOT NULL,
	`detached_reason` text,
	`stop_owed_why` text,
	`ended_listed` integer NOT NULL,
	CONSTRAINT `outer_handle_attachments_pk` PRIMARY KEY(`server_id`, `handle_id`, `task_id`),
	CONSTRAINT "outer_handle_attachments_role_check" CHECK("role" IN ('owner', 'member', 'use', 'claim')),
	CONSTRAINT "outer_handle_attachments_inherit_check" CHECK("inherit" IN ('none', 'children')),
	CONSTRAINT "outer_handle_attachments_release_on_check" CHECK("release_on" IN ('attempt_stop', 'task_end'))
);
--> statement-breakpoint
DROP INDEX IF EXISTS `outer_place_vms_space_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `outer_place_vm_holds_task_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `outer_place_handles_server_idx`;--> statement-breakpoint
CREATE INDEX `outer_handles_space_kind_idx` ON `outer_handles` (`space_id`,`kind`);--> statement-breakpoint
CREATE INDEX `outer_handles_server_place_idx` ON `outer_handles` (`server_id`,`place_key`,`space_id`);--> statement-breakpoint
CREATE INDEX `outer_handles_handle_id_idx` ON `outer_handles` (`handle_id`);--> statement-breakpoint
CREATE INDEX `outer_handle_attachments_task_idx` ON `outer_handle_attachments` (`task_id`);--> statement-breakpoint
INSERT OR IGNORE INTO `outer_handles` (`server_id`, `handle_id`, `plugin_id`, `kind`, `space_id`, `person_id`, `made_by_task_id`, `restricted`, `location_kind`, `place_key`, `vm`, `label`, `mode`, `argument`, `list_tool`, `wake_tool`, `sharing`, `destroy_when`, `blocks_settle`, `metadata_json`, `created_at_millis`, `ended_reason`, `gone_at_millis`)
SELECT `server_id`, `handle_id`, NULL, `server_id`, `space_id`, '', `task_id`, 0, 'place', `place_key`, `vm`, NULL, `mode`, `argument`, `list_tool`, `wake_tool`, 'exclusive', 'owner_ended', 0, NULL, `recorded_at_millis`, `ended_reason`, NULL FROM `outer_place_handles`;--> statement-breakpoint
INSERT OR IGNORE INTO `outer_handle_attachments` (`server_id`, `handle_id`, `task_id`, `role`, `inherit`, `release_on`, `attached_at_millis`, `used_at_millis`, `detached_reason`, `stop_owed_why`, `ended_listed`)
SELECT `server_id`, `handle_id`, `task_id`, 'owner', 'none', 'attempt_stop', `recorded_at_millis`, `recorded_at_millis`, `ended_reason`, `stop_owed_why`, `ended_listed` FROM `outer_place_handles`;--> statement-breakpoint
INSERT OR IGNORE INTO `outer_handles` (`server_id`, `handle_id`, `plugin_id`, `kind`, `space_id`, `person_id`, `made_by_task_id`, `restricted`, `location_kind`, `place_key`, `vm`, `label`, `mode`, `argument`, `list_tool`, `wake_tool`, `sharing`, `destroy_when`, `blocks_settle`, `metadata_json`, `created_at_millis`, `ended_reason`, `gone_at_millis`)
SELECT 'outer:vm', `name`, NULL, 'vm', `space_id`, `person_id`, `made_by`, `restricted`, 'place', `place_id`, `name`, `name`, NULL, NULL, NULL, NULL, 'space_person', 'no_holders', 0, NULL, `made_at_millis`, CASE WHEN `gone_at_millis` IS NULL THEN NULL ELSE 'gone' END, `gone_at_millis` FROM `outer_place_vms`;--> statement-breakpoint
INSERT OR IGNORE INTO `outer_handle_attachments` (`server_id`, `handle_id`, `task_id`, `role`, `inherit`, `release_on`, `attached_at_millis`, `used_at_millis`, `detached_reason`, `stop_owed_why`, `ended_listed`)
SELECT 'outer:vm', `vm_name`, `task_id`, `kind`, 'none', 'task_end', `held_at_millis`, `used_at_millis`, NULL, NULL, 0 FROM `outer_place_vm_holds`;--> statement-breakpoint
DROP TABLE `outer_place_vms`;--> statement-breakpoint
DROP TABLE `outer_place_vm_holds`;--> statement-breakpoint
DROP TABLE `outer_place_handles`;