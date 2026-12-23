PRAGMA defer_foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`title` text DEFAULT '' NOT NULL,
	`document` text DEFAULT '[]' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `__new_pages`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "pages_document_array" CHECK(json_valid("__new_pages"."document") AND json_type("__new_pages"."document") = 'array')
);
--> statement-breakpoint
INSERT INTO `__new_pages`("id", "parent_id", "title", "document", "sort_order") SELECT "id", "parent_id", "title", "document", "sort_order" FROM `pages`;--> statement-breakpoint
DROP TABLE `pages`;--> statement-breakpoint
ALTER TABLE `__new_pages` RENAME TO `pages`;
