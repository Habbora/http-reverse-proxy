import { eq } from "drizzle-orm";
import { db } from "../../core/database/client";
import { proxyRoutesTable } from "../../core/database/schema";
import { UpdateRouteSchema, type CreateRoute, type ProxyRoute, type RouteResponse, type UpdateRoute } from "./proxy.schema";
import { toDomainUrl } from "../../shared/utils/toDomainUrl";

export const proxyRoutesCache = new Map<string, ProxyRoute>();

export class ProxyService {

    static async loadProxyRoutes() {
        const routesDb = db.select().from(proxyRoutesTable).all();
        proxyRoutesCache.clear();
        routesDb.forEach((route) => proxyRoutesCache.set(route.id, route));
    }

    static resolveTargetProxy(hostname: string): ProxyRoute | undefined {
        const [id] = hostname.toLowerCase().split(".", 1);
        const route = id && proxyRoutesCache.get(id);
        return route && route.isActive ? route : undefined;
    }

    static toRouteResponse(route: ProxyRoute): RouteResponse {
        const url = toDomainUrl(route.id, "http");
        return { ...route, proxyUrl: url };
    }

    static async getRoutes(): Promise<RouteResponse[]> {
        const routes = await db.select().from(proxyRoutesTable);
        return routes.map(ProxyService.toRouteResponse);
    }

    static async createRoute(createRoute: CreateRoute): Promise<RouteResponse> {
        try {
            new URL(createRoute.targetUrl || "");
        } catch (error) {
            throw new Error("Invalid target URL");
        }

        const [dbRoute] = await db.insert(proxyRoutesTable)
            .values({ ...createRoute, rewriteLinks: createRoute.rewriteLinks ?? true })
            .returning();

        await ProxyService.loadProxyRoutes();

        return ProxyService.toRouteResponse(dbRoute!);
    }

    static async updateRoute(id: string, updateRoute: UpdateRoute): Promise<RouteResponse> {
        const parsed = UpdateRouteSchema.safeParse(updateRoute);

        try {
            if (parsed.success && parsed.data.targetUrl) {
                new URL(parsed.data.targetUrl || "");
            }
        } catch (error) {
            throw new Error("Invalid target URL");
        }

        if (!parsed.success) throw new Error("Invalid update route");

        const [dbRoute] = await db.update(proxyRoutesTable)
            .set(parsed.data)
            .where(eq(proxyRoutesTable.id, id))
            .returning();

        await ProxyService.loadProxyRoutes();

        return ProxyService.toRouteResponse(dbRoute!);
    }

    static async deleteRoute(id: string) {
        const [dbRoute] = await db.delete(proxyRoutesTable)
            .where(eq(proxyRoutesTable.id, id))
            .returning();

        await ProxyService.loadProxyRoutes();

        return ProxyService.toRouteResponse(dbRoute!);
    }

}
