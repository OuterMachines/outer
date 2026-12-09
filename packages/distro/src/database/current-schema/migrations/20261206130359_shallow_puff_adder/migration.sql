CREATE TABLE `outer_lead_write_outbox` (
	`write_id` text PRIMARY KEY NOT NULL,
	`sequence` integer NOT NULL,
	`owner` text NOT NULL,
	`object_key` text NOT NULL,
	`write_json` text NOT NULL,
	`queued_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outer_lead_write_outbox_sequence_idx` ON `outer_lead_write_outbox` (`owner`,`sequence`);--> statement-breakpoint
CREATE INDEX `outer_lead_write_outbox_key_idx` ON `outer_lead_write_outbox` (`owner`,`object_key`,`sequence`);