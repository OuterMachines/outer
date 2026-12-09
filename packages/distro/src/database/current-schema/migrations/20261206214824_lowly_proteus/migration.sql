CREATE TABLE `outer_lead_carry_content` (
	`owner` text NOT NULL,
	`address` text NOT NULL,
	`task` text NOT NULL,
	`put_at` text NOT NULL,
	CONSTRAINT `outer_lead_carry_content_pk` PRIMARY KEY(`owner`, `address`)
);
--> statement-breakpoint
CREATE INDEX `outer_lead_carry_content_task_idx` ON `outer_lead_carry_content` (`owner`,`task`);