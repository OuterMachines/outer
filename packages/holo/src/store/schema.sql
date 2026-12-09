CREATE TABLE `holo_arrivals` (
	`id` text PRIMARY KEY,
	`from_branch` text NOT NULL,
	`onto_branch` text NOT NULL,
	`paths` text NOT NULL,
	`created_at` text NOT NULL
);

CREATE TABLE `holo_branches` (
	`id` text PRIMARY KEY,
	`repository` text NOT NULL,
	`group_id` text NOT NULL,
	`name` text NOT NULL,
	`base` text NOT NULL,
	`start` text NOT NULL,
	`checkout` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL
);

CREATE TABLE `holo_heads` (
	`repository` text PRIMARY KEY,
	`version` text NOT NULL,
	`generation` integer NOT NULL
);

CREATE TABLE `holo_held` (
	`branch` text NOT NULL,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`address` text,
	`mode` text,
	`basis` text NOT NULL,
	CONSTRAINT `holo_held_pk` PRIMARY KEY(`branch`, `path`)
);

CREATE TABLE `holo_merges` (
	`id` text PRIMARY KEY,
	`branch` text NOT NULL,
	`repository` text NOT NULL,
	`onto` text NOT NULL,
	`state` text NOT NULL,
	`expected_head` text,
	`new_version` text,
	`answer` text,
	`created_at` text NOT NULL
);

CREATE TABLE `holo_operations` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` text NOT NULL,
	`repository` text,
	`branch` text,
	`operation` text NOT NULL,
	`detail` text
);

CREATE TABLE `holo_prewarm_bases` (
	`repository` text NOT NULL,
	`commit_sha` text NOT NULL,
	`dir` text NOT NULL,
	`outputs` text NOT NULL,
	`built_at` text NOT NULL,
	CONSTRAINT `holo_prewarm_bases_pk` PRIMARY KEY(`repository`, `commit_sha`)
);

CREATE TABLE `holo_reads` (
	`branch` text NOT NULL,
	`path` text NOT NULL,
	`version` text NOT NULL,
	CONSTRAINT `holo_reads_pk` PRIMARY KEY(`branch`, `path`)
);

CREATE TABLE `holo_repositories` (
	`id` text PRIMARY KEY,
	`path` text NOT NULL UNIQUE,
	`kind` text NOT NULL,
	`custody` text NOT NULL,
	`line` text,
	`prewarm_script` text NOT NULL,
	`created_at` text NOT NULL
);

CREATE TABLE `holo_saved` (
	`group_id` text NOT NULL,
	`number` integer NOT NULL,
	`branch` text NOT NULL,
	`commit_sha` text NOT NULL,
	`head_sha` text NOT NULL,
	`base` text NOT NULL,
	`bases` text NOT NULL,
	`changed` text NOT NULL,
	`reason` text NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	CONSTRAINT `holo_saved_pk` PRIMARY KEY(`group_id`, `number`)
);

CREATE TABLE `holo_versions` (
	`id` text PRIMARY KEY,
	`repository` text NOT NULL,
	`commit_sha` text NOT NULL,
	`folder_sha` text NOT NULL,
	`ordinal` integer NOT NULL,
	`parent` text,
	`made_by` text NOT NULL,
	`branch` text,
	`created_at` text NOT NULL
);

CREATE INDEX `holo_branches_name` ON `holo_branches` (`repository`,`name`);
CREATE INDEX `holo_merges_branch` ON `holo_merges` (`branch`);
CREATE INDEX `holo_versions_repository` ON `holo_versions` (`repository`);
