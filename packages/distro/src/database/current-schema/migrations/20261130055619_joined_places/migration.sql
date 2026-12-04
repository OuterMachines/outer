CREATE TABLE `outer_place_join_tokens` (
	`token_id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`person_id` text NOT NULL,
	`secret_hash` text NOT NULL,
	`address` text NOT NULL,
	`uses_allowed` integer,
	`uses_spent` integer NOT NULL,
	`made_at_millis` integer NOT NULL,
	`expires_at_millis` integer NOT NULL,
	`revoked_at_millis` integer,
	CONSTRAINT "outer_place_join_tokens_uses_check" CHECK("uses_allowed" IS NULL OR "uses_allowed" >= 1)
);
--> statement-breakpoint
CREATE TABLE `outer_joined_places` (
	`instance_id` text PRIMARY KEY NOT NULL,
	`token_id` text NOT NULL,
	`space_id` text NOT NULL,
	`place_id` text NOT NULL,
	`name` text NOT NULL,
	`labels_json` text NOT NULL,
	`platform` text NOT NULL,
	`architecture` text NOT NULL,
	`as_root` integer NOT NULL,
	`workspace_root` text NOT NULL,
	`ephemeral` integer NOT NULL,
	`credential_hash` text NOT NULL,
	`fence_json` text NOT NULL,
	`state` text NOT NULL,
	`joined_at_millis` integer NOT NULL,
	`seen_at_millis` integer NOT NULL,
	`gone_at_millis` integer,
	`gone_reason` text,
	CONSTRAINT "outer_joined_places_state_check" CHECK("state" IN ('running', 'away', 'gone')),
	CONSTRAINT "outer_joined_places_platform_check" CHECK("platform" IN ('linux', 'macos')),
	CONSTRAINT "outer_joined_places_architecture_check" CHECK("architecture" IN ('arm64', 'x64'))
);
--> statement-breakpoint
CREATE TABLE `outer_place_join_listeners` (
	`host` text PRIMARY KEY NOT NULL,
	`port` integer NOT NULL,
	`default_port` integer NOT NULL,
	`chosen_at_millis` integer NOT NULL,
	CONSTRAINT "outer_place_join_listeners_port_check" CHECK("port" >= 1 AND "port" <= 65535)
);
--> statement-breakpoint
CREATE TABLE `outer_place_session_epochs` (
	`scope` text PRIMARY KEY NOT NULL,
	`epoch` integer NOT NULL,
	CONSTRAINT "outer_place_session_epochs_epoch_check" CHECK("epoch" >= 1)
);
--> statement-breakpoint
CREATE TABLE `outer_joined_place_sessions` (
	`process_id` text PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`task_id` text NOT NULL,
	`targets_json` text NOT NULL,
	`opened_at_millis` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outer_place_instances` (
	`instance_id` text PRIMARY KEY NOT NULL,
	`credential_hash` text NOT NULL,
	`fence_json` text NOT NULL,
	`folder` text NOT NULL,
	`executable_path` text NOT NULL,
	`instance_key` text,
	`process_id` integer,
	`birth_identity` text,
	`state` text NOT NULL,
	`made_at_millis` integer NOT NULL,
	`seen_at_millis` integer NOT NULL,
	`gone_at_millis` integer,
	`gone_reason` text,
	CONSTRAINT "outer_place_instances_state_check" CHECK("state" IN ('starting', 'running', 'away', 'gone'))
);
--> statement-breakpoint
CREATE TABLE `outer_place_processes` (
	`instance_id` text NOT NULL,
	`process_ref` text NOT NULL,
	`role` text NOT NULL,
	`within_ref` text,
	`task_id` text,
	`attempt_id` text,
	`tool_call_id` text,
	`place_id` text,
	`command` text,
	`server_key` text,
	`started_at_millis` integer NOT NULL,
	`state` text NOT NULL,
	`exit_json` text,
	`ended_reason` text,
	`delivery` text,
	CONSTRAINT `outer_place_processes_pk` PRIMARY KEY(`instance_id`, `process_ref`),
	CONSTRAINT "outer_place_processes_role_check" CHECK("role" IN ('runner', 'command-host', 'command', 'tool-server', 'bridge', 'other')),
	CONSTRAINT "outer_place_processes_state_check" CHECK("state" IN ('running', 'jobs', 'exited', 'ended')),
	CONSTRAINT "outer_place_processes_delivery_check" CHECK("delivery" IS NULL OR "delivery" IN ('note', 'promised', 'message'))
);
--> statement-breakpoint
CREATE TABLE `outer_place_relays` (
	`relay_id` text PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`port` integer NOT NULL,
	`socket_path` text,
	`made_at_millis` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outer_place_relay_launches` (
	`launch_id` text PRIMARY KEY NOT NULL,
	`relay_id` text NOT NULL,
	`task_id` text NOT NULL,
	`sealed` text NOT NULL,
	`restore_json` text NOT NULL,
	`made_at_millis` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `outer_place_exec_launches` (
	`launch_id` text PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`task_id` text NOT NULL,
	`launch_key` text NOT NULL,
	`sealed` text NOT NULL,
	`restore_json` text NOT NULL,
	`made_at_millis` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outer_place_join_tokens_secret_idx` ON `outer_place_join_tokens` (`secret_hash`);--> statement-breakpoint
CREATE INDEX `outer_place_join_tokens_space_idx` ON `outer_place_join_tokens` (`space_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_joined_places_place_idx` ON `outer_joined_places` (`place_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_joined_places_credential_idx` ON `outer_joined_places` (`credential_hash`);--> statement-breakpoint
CREATE INDEX `outer_joined_places_token_idx` ON `outer_joined_places` (`token_id`);--> statement-breakpoint
CREATE INDEX `outer_joined_places_space_idx` ON `outer_joined_places` (`space_id`);--> statement-breakpoint
CREATE INDEX `outer_joined_place_sessions_instance_idx` ON `outer_joined_place_sessions` (`instance_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_place_instances_credential_idx` ON `outer_place_instances` (`credential_hash`);--> statement-breakpoint
CREATE INDEX `outer_place_instances_state_idx` ON `outer_place_instances` (`state`);--> statement-breakpoint
CREATE INDEX `outer_place_processes_task_idx` ON `outer_place_processes` (`task_id`,`tool_call_id`);--> statement-breakpoint
CREATE INDEX `outer_place_relays_instance_idx` ON `outer_place_relays` (`instance_id`);--> statement-breakpoint
CREATE INDEX `outer_place_relay_launches_relay_idx` ON `outer_place_relay_launches` (`relay_id`);--> statement-breakpoint
CREATE INDEX `outer_place_exec_launches_instance_idx` ON `outer_place_exec_launches` (`instance_id`,`task_id`,`launch_key`);