ALTER TABLE `outer_program_replays` ADD `snapshot_json` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_outer_program_replays` (
	`task_id` text PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`values_json` text NOT NULL,
	`snapshot_json` text,
	`opened_at` text NOT NULL,
	CONSTRAINT "outer_program_replays_values_check" CHECK(json_valid("values_json") AND json_type("values_json") = 'object'),
	CONSTRAINT "outer_program_replays_snapshot_check" CHECK("snapshot_json" IS NULL OR (json_valid("snapshot_json") AND json_type("snapshot_json") = 'object'))
);
--> statement-breakpoint
INSERT INTO `__new_outer_program_replays`(`task_id`, `attempt_id`, `values_json`, `opened_at`) SELECT `task_id`, `attempt_id`, `values_json`, `opened_at` FROM `outer_program_replays`;--> statement-breakpoint
DROP TABLE `outer_program_replays`;--> statement-breakpoint
ALTER TABLE `__new_outer_program_replays` RENAME TO `outer_program_replays`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `outer_program_replays_attempt_idx` ON `outer_program_replays` (`attempt_id`);