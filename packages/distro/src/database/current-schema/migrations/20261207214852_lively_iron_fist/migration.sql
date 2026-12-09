CREATE TABLE `outer_shared_space_invites` (
	`invite_id` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`owner_person_id` text NOT NULL,
	`role` text NOT NULL,
	`label` text,
	`code_hash` text NOT NULL,
	`status` text NOT NULL,
	`wrong_guesses` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`joined_person_id` text,
	CONSTRAINT `fk_outer_shared_space_invites_space_id_outer_user_spaces_id_fk` FOREIGN KEY (`space_id`) REFERENCES `outer_user_spaces`(`id`) ON DELETE CASCADE,
	CONSTRAINT "outer_shared_space_invites_role_check" CHECK("role" IN ('contributor', 'viewer')),
	CONSTRAINT "outer_shared_space_invites_status_check" CHECK("status" IN ('waiting', 'used', 'revoked', 'spent')),
	CONSTRAINT "outer_shared_space_invites_wrong_guesses_check" CHECK("wrong_guesses" >= 0)
);
--> statement-breakpoint
CREATE TABLE `outer_shared_space_room_members` (
	`space_id` text NOT NULL,
	`person_id` text NOT NULL,
	`display_name` text,
	`role` text NOT NULL,
	`status` text NOT NULL,
	`room_public_key` text NOT NULL,
	`revision` integer NOT NULL,
	`joined_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `outer_shared_space_room_members_pk` PRIMARY KEY(`space_id`, `person_id`),
	CONSTRAINT `fk_outer_shared_space_room_members_space_id_outer_user_spaces_id_fk` FOREIGN KEY (`space_id`) REFERENCES `outer_user_spaces`(`id`) ON DELETE CASCADE,
	CONSTRAINT "outer_shared_space_room_members_role_check" CHECK("role" IN ('contributor', 'viewer')),
	CONSTRAINT "outer_shared_space_room_members_status_check" CHECK("status" IN ('active', 'revoked')),
	CONSTRAINT "outer_shared_space_room_members_revision_check" CHECK("revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE `outer_shared_space_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`space_id` text NOT NULL,
	`owner_person_id` text NOT NULL,
	`member_person_id` text NOT NULL,
	`room_public_key` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`consumed_at` text,
	CONSTRAINT `fk_outer_shared_space_sessions_space_id_outer_user_spaces_id_fk` FOREIGN KEY (`space_id`) REFERENCES `outer_user_spaces`(`id`) ON DELETE CASCADE,
	CONSTRAINT "outer_shared_space_sessions_kind_check" CHECK("kind" IN ('http', 'socket_ticket'))
);
--> statement-breakpoint
CREATE TABLE `outer_joined_remote_spaces` (
	`person_id` text NOT NULL,
	`space_id` text NOT NULL,
	`local_slug` text NOT NULL,
	`remote_slug` text NOT NULL,
	`name` text NOT NULL,
	`owner_person_id` text NOT NULL,
	`owner_name` text,
	`role` text NOT NULL,
	`status` text NOT NULL,
	`addresses_json` text NOT NULL,
	`room_public_key` text NOT NULL,
	`room_private_key` text NOT NULL,
	`joined_at` text NOT NULL,
	`last_synced_at` text,
	`updated_at` text NOT NULL,
	CONSTRAINT `outer_joined_remote_spaces_pk` PRIMARY KEY(`person_id`, `space_id`),
	CONSTRAINT "outer_joined_remote_spaces_role_check" CHECK("role" IN ('contributor', 'viewer')),
	CONSTRAINT "outer_joined_remote_spaces_status_check" CHECK("status" IN ('connected', 'offline', 'revoked'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outer_shared_space_invites_code_hash_uidx` ON `outer_shared_space_invites` (`code_hash`);--> statement-breakpoint
CREATE INDEX `outer_shared_space_invites_space_status_idx` ON `outer_shared_space_invites` (`space_id`,`status`);--> statement-breakpoint
CREATE INDEX `outer_shared_space_room_members_person_idx` ON `outer_shared_space_room_members` (`person_id`,`status`);--> statement-breakpoint
CREATE INDEX `outer_shared_space_sessions_member_idx` ON `outer_shared_space_sessions` (`space_id`,`member_person_id`);--> statement-breakpoint
CREATE INDEX `outer_shared_space_sessions_expiry_idx` ON `outer_shared_space_sessions` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `outer_joined_remote_spaces_person_slug_uidx` ON `outer_joined_remote_spaces` (`person_id`,`local_slug`);