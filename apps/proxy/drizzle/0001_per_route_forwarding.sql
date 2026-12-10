ALTER TABLE `proxy_routes_table` ADD `rewrite_links` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `proxy_routes_table` ADD `origin_aliases` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `proxy_routes_table` ADD `precompressed_assets` integer DEFAULT false NOT NULL;