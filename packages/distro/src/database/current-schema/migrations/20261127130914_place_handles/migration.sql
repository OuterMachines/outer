CREATE TABLE `outer_place_handles` (
	`task_id` text NOT NULL,
	`space_id` text NOT NULL,
	`server_id` text NOT NULL,
	`handle_id` text NOT NULL,
	`argument` text NOT NULL,
	`list_tool` text,
	`wake_tool` text,
	`place_key` text NOT NULL,
	`vm` text,
	`mode` text,
	`recorded_at_millis` integer NOT NULL,
	`ended_reason` text,
	`ended_listed` integer NOT NULL,
	`stop_owed_why` text,
	CONSTRAINT `outer_place_handles_pk` PRIMARY KEY(`task_id`, `server_id`, `handle_id`)
);
--> statement-breakpoint
CREATE TABLE `outer_place_server_holders` (
	`owner_kind` text NOT NULL,
	`owner_id` text NOT NULL,
	`place_id` text NOT NULL,
	`server_key` text NOT NULL,
	`space_id` text NOT NULL,
	`process_id` integer NOT NULL,
	`birth_identity` text NOT NULL,
	`executable` text NOT NULL,
	`words` text NOT NULL,
	`recorded_at_millis` integer NOT NULL,
	CONSTRAINT `outer_place_server_holders_pk` PRIMARY KEY(`owner_kind`, `owner_id`, `place_id`, `server_key`)
);
--> statement-breakpoint
CREATE INDEX `outer_place_handles_server_idx` ON `outer_place_handles` (`server_id`,`place_key`,`space_id`);