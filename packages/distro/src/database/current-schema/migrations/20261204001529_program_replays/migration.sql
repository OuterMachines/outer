CREATE TABLE `outer_program_replays` (
	`task_id` text PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`values_json` text NOT NULL,
	`opened_at` text NOT NULL,
	CONSTRAINT "outer_program_replays_values_check" CHECK(json_valid("values_json") AND json_type("values_json") = 'object')
);
--> statement-breakpoint
CREATE TABLE `outer_program_replay_calls` (
	`task_id` text NOT NULL,
	`call_index` integer NOT NULL,
	`path` text NOT NULL,
	`input_digest` text NOT NULL,
	`readings_json` text NOT NULL,
	`outcome_json` text,
	CONSTRAINT `outer_program_replay_calls_pk` PRIMARY KEY(`task_id`, `call_index`),
	CONSTRAINT "outer_program_replay_calls_index_check" CHECK("call_index" > 0),
	CONSTRAINT "outer_program_replay_calls_json_check" CHECK(json_valid("readings_json") AND ("outcome_json" IS NULL OR json_valid("outcome_json")))
);
--> statement-breakpoint
CREATE INDEX `outer_program_replays_attempt_idx` ON `outer_program_replays` (`attempt_id`);