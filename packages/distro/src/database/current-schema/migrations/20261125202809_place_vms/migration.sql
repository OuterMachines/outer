CREATE TABLE `outer_place_vms` (
	`name` text PRIMARY KEY NOT NULL,
	`place_id` text NOT NULL,
	`space_id` text NOT NULL,
	`person_id` text NOT NULL,
	`made_by` text NOT NULL,
	`restricted` integer NOT NULL,
	`made_at_millis` integer NOT NULL,
	`gone_at_millis` integer
);
--> statement-breakpoint
CREATE TABLE `outer_place_vm_holds` (
	`vm_name` text NOT NULL,
	`task_id` text NOT NULL,
	`kind` text NOT NULL,
	`held_at_millis` integer NOT NULL,
	`used_at_millis` integer NOT NULL,
	CONSTRAINT `outer_place_vm_holds_pk` PRIMARY KEY(`vm_name`, `task_id`),
	CONSTRAINT "outer_place_vm_holds_kind_check" CHECK("kind" IN ('use', 'claim'))
);
--> statement-breakpoint
CREATE INDEX `outer_place_vms_space_idx` ON `outer_place_vms` (`space_id`,`place_id`);--> statement-breakpoint
CREATE INDEX `outer_place_vm_holds_task_idx` ON `outer_place_vm_holds` (`task_id`);