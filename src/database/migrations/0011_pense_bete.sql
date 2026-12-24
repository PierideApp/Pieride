CREATE TABLE `memos` (
	`service_id` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`dirty` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE cascade
);
