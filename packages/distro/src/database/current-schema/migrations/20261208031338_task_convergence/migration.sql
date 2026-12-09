CREATE TABLE `outer_lead_task_heads` (
	`owner` text NOT NULL,
	`task` text NOT NULL,
	`cut_revision` integer NOT NULL,
	`head` integer NOT NULL,
	`chain` text NOT NULL,
	`records` integer NOT NULL,
	`space` text,
	`root_id` text,
	`state_known` integer NOT NULL,
	`settled` integer NOT NULL,
	`outcome` text,
	`holder` text,
	CONSTRAINT `outer_lead_task_heads_pk` PRIMARY KEY(`owner`, `task`)
);
--> statement-breakpoint
CREATE TABLE `outer_lead_task_lag` (
	`owner` text NOT NULL,
	`task` text NOT NULL,
	`taken_through` integer NOT NULL,
	`processed` integer NOT NULL,
	`since` integer NOT NULL,
	CONSTRAINT `outer_lead_task_lag_pk` PRIMARY KEY(`owner`, `task`)
);
--> statement-breakpoint
CREATE TABLE `outer_task_checkpoint_checks` (
	`owner` text NOT NULL,
	`revision` integer NOT NULL,
	`chain` text NOT NULL,
	`computer` text NOT NULL,
	`digest` text,
	`state` text NOT NULL,
	`tasks_json` text,
	`last_checked` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `outer_task_checkpoint_checks_pk` PRIMARY KEY(`owner`, `revision`, `chain`, `computer`)
);
--> statement-breakpoint
CREATE TABLE `outer_task_checkpoint_states` (
	`record_id` text PRIMARY KEY NOT NULL,
	`before_digest` text,
	`after_digest` text NOT NULL,
	`before_shared_digest` text,
	`after_shared_digest` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `outer_lead_feed` ADD `previous_task_revision` integer;--> statement-breakpoint
ALTER TABLE `outer_lead_backfill` ADD `has_task_heads` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `outer_lead_task_heads_space_idx` ON `outer_lead_task_heads` (`owner`,`space`);--> statement-breakpoint
CREATE INDEX `outer_task_checkpoint_checks_work_idx` ON `outer_task_checkpoint_checks` (`owner`,`state`,`revision`);