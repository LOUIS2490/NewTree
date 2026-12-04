CREATE TABLE `nt_operations` (
	`owner` text NOT NULL,
	`id` text NOT NULL,
	`hash` text NOT NULL,
	`response` text NOT NULL,
	PRIMARY KEY(`owner`, `id`)
);
--> statement-breakpoint
CREATE TABLE `nt_records` (
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`id` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`owner`, `kind`, `id`)
);
--> statement-breakpoint
CREATE TABLE `nt_spaces` (
	`owner` text PRIMARY KEY NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`write_token` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `nt_uploads` (
	`owner` text NOT NULL,
	`token` text NOT NULL,
	`object_key` text NOT NULL,
	`meta` text NOT NULL,
	`digest` text NOT NULL,
	`status` text NOT NULL,
	`expires` integer NOT NULL,
	PRIMARY KEY(`owner`, `token`)
);
--> statement-breakpoint
CREATE INDEX `nt_uploads_cleanup` ON `nt_uploads` (`owner`,`status`,`expires`);