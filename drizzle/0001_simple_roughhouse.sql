CREATE TABLE `nt_auth_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`bucket` integer NOT NULL,
	`attempts` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `nt_company` (
	`id` integer PRIMARY KEY NOT NULL,
	`space_owner` text NOT NULL,
	`setup_identity` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `nt_staff_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`auth_version` integer NOT NULL,
	`expires` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `nt_staff_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `nt_staff_session_expiry` ON `nt_staff_sessions` (`expires`);--> statement-breakpoint
CREATE TABLE `nt_staff_users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`name` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text NOT NULL,
	`active` integer NOT NULL,
	`auth_version` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `nt_staff_users_username_unique` ON `nt_staff_users` (`username`);--> statement-breakpoint
ALTER TABLE `nt_operations` ADD `actor_id` text;--> statement-breakpoint
ALTER TABLE `nt_operations` ADD `actor_role` text;