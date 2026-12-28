CREATE TABLE IF NOT EXISTS `holiday_days` (
	`service_id` text NOT NULL,
	`day` integer NOT NULL,
	PRIMARY KEY(`service_id`, `day`),
	FOREIGN KEY (`service_id`) REFERENCES `services`(`id`) ON UPDATE no action ON DELETE cascade
);
