CREATE TABLE `outer_folder_local_mirrors` (
	`folder_id` text PRIMARY KEY NOT NULL,
	`local_path` text NOT NULL,
	`sync_policy` text NOT NULL,
	`vcs_divergence_policy` text NOT NULL,
	`last_synced_version_id` text,
	`last_synced_tree_digest` text,
	`last_synced_at` text,
	`sync_state` text NOT NULL,
	`state_detail` text,
	`conflict_paths_json` text NOT NULL,
	`sentinel_id` text,
	`missing_since` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_outer_folder_local_mirrors_folder_id_outer_space_folders_folder_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `outer_space_folders`(`folder_id`) ON DELETE CASCADE,
	CONSTRAINT "outer_folder_local_mirrors_policy_check" CHECK("sync_policy" IN ('auto', 'paused')),
	CONSTRAINT "outer_folder_local_mirrors_vcs_policy_check" CHECK("vcs_divergence_policy" IN ('smart_rebase', 'merge_commit', 'ask')),
	CONSTRAINT "outer_folder_local_mirrors_state_check" CHECK("sync_state" IN ('in_sync', 'syncing', 'ahead_local', 'behind_lead', 'dirty_conflict', 'diverged_conflict', 'missing_path', 'paused', 'error'))
);
--> statement-breakpoint
ALTER TABLE `outer_space_folders` ADD `authority_kind` text;--> statement-breakpoint
ALTER TABLE `outer_space_folders` ADD `authority_computer_id` text;--> statement-breakpoint
ALTER TABLE `outer_space_folders` ADD `remotes_json` text;--> statement-breakpoint
ALTER TABLE `outer_space_folder_versions` ADD `lead_bundle_json` text;--> statement-breakpoint
CREATE UNIQUE INDEX `outer_folder_local_mirrors_path_uidx` ON `outer_folder_local_mirrors` (`local_path`);