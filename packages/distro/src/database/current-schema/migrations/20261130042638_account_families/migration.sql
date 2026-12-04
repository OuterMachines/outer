PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_outer_plugin_accounts` (
	`account_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`identity` text NOT NULL,
	`label` text NOT NULL,
	`method_id` text NOT NULL,
	`secret_name` text NOT NULL,
	`scopes_json` text NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`egress_only` integer DEFAULT 0 NOT NULL,
	`problem` text,
	`provider_id` text,
	`family` text NOT NULL,
	`credential_type` text,
	`version` integer DEFAULT 1 NOT NULL,
	`custody` text DEFAULT 'vault' NOT NULL,
	`lent_by` text,
	`import_source` text,
	`received_from` text,
	`carried_from` text,
	`peer_login_id` text,
	`commit_name` text,
	`commit_email` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "outer_plugin_accounts_default_check" CHECK("is_default" IN (0, 1)),
	CONSTRAINT "outer_plugin_accounts_egress_only_check" CHECK("egress_only" IN (0, 1)),
	CONSTRAINT "outer_plugin_accounts_custody_check" CHECK("custody" IN ('vault', 'computer', 'lent'))
);
--> statement-breakpoint
INSERT INTO `__new_outer_plugin_accounts`(`account_id`, `person_id`, `plugin_id`, `identity`, `label`, `method_id`, `secret_name`, `scopes_json`, `is_default`, `egress_only`, `problem`, `provider_id`, `family`, `credential_type`, `version`, `custody`, `lent_by`, `import_source`, `received_from`, `carried_from`, `peer_login_id`, `commit_name`, `commit_email`, `created_at`, `updated_at`) SELECT `account_id`, `person_id`, `plugin_id`, `identity`, `label`, `method_id`, `secret_name`, `scopes_json`, `is_default`, `egress_only`, `problem`, `provider_id`, `family`, `credential_type`, `version`, `custody`, `lent_by`, `import_source`, `received_from`, `carried_from`, `peer_login_id`, `commit_name`, `commit_email`, `created_at`, `updated_at` FROM `outer_plugin_accounts`;--> statement-breakpoint
DROP TABLE `outer_plugin_accounts`;--> statement-breakpoint
ALTER TABLE `__new_outer_plugin_accounts` RENAME TO `outer_plugin_accounts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_outer_plugin_accounts_person` ON `outer_plugin_accounts` (`person_id`,`plugin_id`);--> statement-breakpoint
CREATE INDEX `idx_outer_plugin_accounts_family` ON `outer_plugin_accounts` (`person_id`,`family`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_outer_plugin_accounts_default` ON `outer_plugin_accounts` (`person_id`,`family`) WHERE "outer_plugin_accounts"."is_default" = 1;--> statement-breakpoint
CREATE INDEX `idx_outer_plugin_accounts_provider` ON `outer_plugin_accounts` (`person_id`,`provider_id`);