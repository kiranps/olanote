CREATE TABLE `pages` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`title` text NOT NULL,
	`document` text NOT NULL,
	`sort_order` integer NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `pages`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pages_document_array" CHECK(json_valid("pages"."document") AND json_type("pages"."document") = 'array')
);
