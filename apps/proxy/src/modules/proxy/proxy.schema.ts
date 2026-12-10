import { createSelectSchema } from "drizzle-zod";
import { z } from "zod";
import { proxyRoutesTable } from "../../core/database/schema";

// Validate the input before the URL parser can discard credentials or normalize a path.
const originAlias = z.string().regex(/^https?:\/\/[^\s/@?#\\*]+\/?$/i)
    .transform((value, context) => {
        const url = URL.parse(value);
        if (!url?.hostname) {
            context.addIssue({ code: "custom", message: "Expected an HTTP(S) origin" });
            return z.NEVER;
        }
        return url.origin;
    });

export const RouteSchema = createSelectSchema(proxyRoutesTable, { originAliases: z.array(originAlias) });
export type ProxyRoute = z.infer<typeof RouteSchema>

export const CreateRouteSchema = RouteSchema.omit({ id: true, isActive: true })
    .partial({ rewriteLinks: true, originAliases: true, precompressedAssets: true })
export type CreateRoute = z.infer<typeof CreateRouteSchema>

export const UpdateRouteSchema = RouteSchema.omit({ id: true }).partial()
export type UpdateRoute = z.infer<typeof UpdateRouteSchema>

export const RouteResponseSchema = RouteSchema.extend({ proxyUrl: z.string() })
export type RouteResponse = z.infer<typeof RouteResponseSchema>
