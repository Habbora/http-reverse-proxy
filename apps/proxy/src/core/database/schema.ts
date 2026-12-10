import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { generateId } from "../../shared/utils/generateId";

export const proxyRoutesTable = sqliteTable("proxy_routes_table", {
    id: text("id").primaryKey().$defaultFn(() => generateId()),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    proxyName: text("proxy_name").notNull().unique(),
    targetUrl: text("target_url").notNull(),
    rewriteLinks: integer("rewrite_links", { mode: "boolean" }).notNull().default(false),
    originAliases: text("origin_aliases", { mode: "json" }).$type<string[]>().notNull().default([]),
    precompressedAssets: integer("precompressed_assets", { mode: "boolean" }).notNull().default(false),
})
