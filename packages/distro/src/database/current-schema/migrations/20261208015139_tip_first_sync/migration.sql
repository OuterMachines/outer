CREATE TABLE `outer_lead_backfill` (
	`owner` text PRIMARY KEY NOT NULL,
	`cut_revision` integer NOT NULL,
	`before_revision` integer NOT NULL,
	`state` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `outer_lead_feed` ADD `space` text;--> statement-breakpoint
ALTER TABLE `outer_lead_feed` ADD `task` text;--> statement-breakpoint
CREATE INDEX `outer_lead_feed_task_idx` ON `outer_lead_feed` (`owner`,`task`,`revision`);--> statement-breakpoint
CREATE INDEX `outer_lead_feed_space_task_idx` ON `outer_lead_feed` (`owner`,`space`,`task`,`revision`);--> statement-breakpoint
CREATE INDEX `outer_lead_feed_settled_idx` ON `outer_lead_feed` (`owner`,`task`,`revision`) WHERE "kind" = 'record' AND json_extract("entry_json", '$.item.record.body.kind') = 'conversation/task.settled.v1';--> statement-breakpoint
UPDATE `outer_lead_feed` SET `space` = json_extract(`entry_json`, '$.item.record.body.space'), `task` = json_extract(`entry_json`, '$.item.record.body.task') WHERE `kind` IN ('record', 'set_aside');
