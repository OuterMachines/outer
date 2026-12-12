CREATE TABLE `outer_offline_clocks` (
	`owner` text PRIMARY KEY NOT NULL,
	`observed_at` integer NOT NULL,
	`invalid_before` integer
);
--> statement-breakpoint
CREATE TABLE `outer_offline_withdrawals` (
	`owner` text NOT NULL,
	`host` text NOT NULL,
	`peer` text NOT NULL,
	`space_id` text NOT NULL,
	CONSTRAINT `outer_offline_withdrawals_pk` PRIMARY KEY(`owner`, `host`, `peer`, `space_id`)
);
--> statement-breakpoint
CREATE TABLE `outer_pending_place_closures` (
	`owner_id` text NOT NULL,
	`task_id` text NOT NULL,
	`computer_id` text NOT NULL,
	`place_id` text NOT NULL,
	CONSTRAINT `outer_pending_place_closures_pk` PRIMARY KEY(`owner_id`, `task_id`, `computer_id`, `place_id`)
);
--> statement-breakpoint
CREATE TABLE `outer_hosted_place_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`origin` text NOT NULL,
	`task_id` text NOT NULL,
	`place_id` text NOT NULL,
	`attempt_id` text NOT NULL,
	`request_digest` text NOT NULL,
	`admitted_at` integer NOT NULL,
	`completed_at` integer,
	`result_json` text
);
--> statement-breakpoint
CREATE TABLE `outer_task_continuity` (
	`owner_id` text NOT NULL,
	`space_id` text NOT NULL,
	`task_id` text NOT NULL,
	`local_birth` text,
	`selected_place` text,
	`selected_computer` text,
	`reason` text,
	`needs_review` integer NOT NULL,
	`cancellation_pending` integer NOT NULL,
	CONSTRAINT `outer_task_continuity_pk` PRIMARY KEY(`owner_id`, `task_id`)
);
--> statement-breakpoint
ALTER TABLE `outer_space_folder_versions` ADD `conflict_with` text;--> statement-breakpoint
CREATE INDEX `outer_hosted_place_receipts_task_idx` ON `outer_hosted_place_receipts` (`person_id`,`task_id`,`place_id`);