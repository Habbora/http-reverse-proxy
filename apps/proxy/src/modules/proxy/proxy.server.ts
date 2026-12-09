import { ProxyService } from "./proxy.service";

function stripHopByHopHeaders(headers: Headers) {
    const cleaned = new Headers(headers);
    const connectionTokens = (headers.get("connection") ?? "").split(",");
    for (const name of [
        ...connectionTokens, "connection", "keep-alive", "proxy-authenticate",
        "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
    ]) {
        const token = name.trim();
        if (/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/.test(token)) cleaned.delete(token);
    }

    return cleaned;
}

function sanitizeRequestHeaders(headers: Headers) {
    const cleaned = stripHopByHopHeaders(headers);
    cleaned.delete("host");

    // Add X-Forwarded-* headers
    cleaned.set("x-forwarded-proto", "http");
    cleaned.set("x-forwarded-host", headers.get("host") || "");

    // Prevent fetch from advertising encodings on behalf of a client that sent none.
    if (!cleaned.has("accept-encoding")) cleaned.set("accept-encoding", "identity");

    return cleaned;
}

const TIMEOUT = 30_000;

export class ProxyServer {
    private server: Bun.Server<undefined>;

    get port() {
        return this.server.port!;
    }

    stop() {
        return this.server.stop(true);
    }

    constructor(port: number, private proxyDomain?: string) {
        this.server = Bun.serve({
            port,
            fetch: async (req: Request) => {
                // Get the URL
                const url = new URL(req.url);

                // Match the proxy subdomain to the target server
                const targetServer = this.matchProxySubDomain(url.hostname);
                if (!targetServer) return new Response("Not Found", { status: 404 });

                // Build the target URL
                const targetUrl = targetServer + url.pathname + url.search;

                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), TIMEOUT);

                try {
                    const response = await fetch(targetUrl, {
                        method: req.method,
                        headers: sanitizeRequestHeaders(req.headers),
                        body: req.body,
                        signal: controller.signal,
                        redirect: "manual",
                        decompress: false,
                    });

                    clearTimeout(timeoutId);

                    return new Response(response.body, {
                        status: response.status,
                        headers: stripHopByHopHeaders(response.headers),
                    });

                } catch (error: any) {
                    clearTimeout(timeoutId);

                    if (error.name === "AbortError") {
                        return new Response("Gateway Timeout", { status: 504 });
                    }

                    return new Response("Internal Server Error", { status: 500 });
                }
            }
        });
    }

    private matchProxySubDomain = (domain: string) => {
        return ProxyService.resolveTargetProxy(domain)?.targetUrl;
    }
}

export const startProxyServer = async (port: number, proxyDomain?: string) => {
    await ProxyService.loadProxyRoutes();
    const proxyServer = new ProxyServer(port, proxyDomain);
    return proxyServer;
}
