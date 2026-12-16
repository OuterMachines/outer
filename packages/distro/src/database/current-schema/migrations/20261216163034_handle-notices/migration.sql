CREATE TABLE `outer_handle_notices` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`server_id` text NOT NULL,
	`handle_id` text NOT NULL,
	`attached_at_millis` integer NOT NULL,
	`notice_key` text NOT NULL,
	`text` text NOT NULL,
	`mode` text NOT NULL,
	`fallback` text NOT NULL,
	`created_at_millis` integer NOT NULL,
	`claimed_by` text,
	`grant_revision` text
);
--> statement-breakpoint
CREATE INDEX `outer_handle_notices_task_idx` ON `outer_handle_notices` (`task_id`,`claimed_by`,`mode`);--> statement-breakpoint
CREATE INDEX `outer_handle_notices_outbox_idx` ON `outer_handle_notices` (`claimed_by`,`mode`,`created_at_millis`);