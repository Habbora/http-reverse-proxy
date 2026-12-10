import z from "zod"

const originAlias = z.string().refine(value =>
    /^https?:\/\/[^\s/?#@\\*]+\/?$/i.test(value) && URL.canParse(value),
    "Informe uma origem HTTP ou HTTPS por linha, apenas com protocolo, host e porta opcional.",
)

export const ProxyRoute = z.object({
    id: z.string(),
    isActive: z.boolean(),
    proxyName: z.string(),
    proxyUrl: z.url(),
    targetUrl: z.url(),
    rewriteLinks: z.boolean().optional(),
    precompressedAssets: z.boolean().optional(),
    originAliases: z.array(originAlias).optional(),
})
export type ProxyRoute = z.infer<typeof ProxyRoute>

export const CreateProxyRouteInput = ProxyRoute.omit({ id: true, isActive: true, proxyUrl: true })
export type CreateProxyRouteInput = z.infer<typeof CreateProxyRouteInput>

export const UpdateProxyRouteInput = ProxyRoute.omit({ id: true, proxyUrl: true }).partial()
export type UpdateProxyRouteInput = z.infer<typeof UpdateProxyRouteInput>

export type SaveRouteResult = { ok: true; route: ProxyRoute } | { ok: false; error: string };

export interface ProxyApiError extends Error {
  status?: number;
  details?: string;
}

export type ProxyErrorLike = {
  status?: number;
  details?: unknown;
  message?: string;
};
