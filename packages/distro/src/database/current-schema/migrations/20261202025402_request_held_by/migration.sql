ALTER TABLE `outer_request_task_projection` ADD `held_by_task_id` text;--> statement-breakpoint
ALTER TABLE `outer_request_task_projection` ADD `shown_at` text;--> statement-breakpoint
CREATE INDEX `outer_request_task_projection_held_by_idx` ON `outer_request_task_projection` (`held_by_task_id`);