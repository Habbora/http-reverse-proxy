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

function acceptsGzip(headers: Headers) {
    let wildcard = false;
    for (const entry of (headers.get("accept-encoding") ?? "").toLowerCase().split(",")) {
        const [coding, weight = "q=1"] = entry.trim().split(/\s*;\s*/);
        const match = /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(weight);
        const allowed = !!match && Number(match[1]) > 0;
        if (coding === "gzip") return allowed;
        if (coding === "*") wildcard = allowed;
    }
    return wildcard;
}

async function deviceAssetResponse(response: Response, target: URL, options: RequestInit) {
    let selected = response;
    const sidecar = new URL(target);
    sidecar.pathname += ".gz";
    const requestHeaders = new Headers(options.headers);
    if (acceptsGzip(requestHeaders)) {
        requestHeaders.set("accept-encoding", "identity");
        const archive = await fetch(sidecar, { ...options, headers: requestHeaders });
        const type = archive.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        const isArchive = type === "application/x-gzip" || type === "application/gzip" || type === "application/octet-stream";
        if (archive.status === 304 || ((archive.status === 200 || archive.status === 206) && isArchive)) {
            await response.body?.cancel();
            selected = archive;
        } else {
            await archive.body?.cancel();
        }
    }

    const headers = stripHopByHopHeaders(selected.headers);
    const vary = (headers.get("vary") ?? "").toLowerCase().split(",").map(name => name.trim());
    if (!vary.includes("*") && !vary.includes("accept-encoding")) headers.append("vary", "Accept-Encoding");
    if (selected !== response) {
        headers.set("content-type", target.pathname.endsWith(".css") ? "text/css" : "application/javascript");
        headers.set("content-encoding", "gzip");
        headers.delete("content-disposition");
    }
    return new Response(selected.body, { status: selected.status, headers });
}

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
                    const options: RequestInit = {
                        method: req.method,
                        headers: sanitizeRequestHeaders(req.headers),
                        body: req.body,
                        signal: controller.signal,
                        redirect: "manual",
                        decompress: false,
                    };
                    const response = await fetch(targetUrl, options);
                    if (response.status === 404 && (req.method === "GET" || req.method === "HEAD") &&
                        url.pathname.startsWith("/doc/") && /\.(js|css)$/.test(url.pathname)) {
                        return await deviceAssetResponse(response, new URL(targetUrl), options);
                    }

                    return new Response(response.body, {
                        status: response.status,
                        headers: stripHopByHopHeaders(response.headers),
                    });

                } catch (error: any) {
                    if (error.name === "AbortError") {
                        return new Response("Gateway Timeout", { status: 504 });
                    }

                    return new Response("Internal Server Error", { status: 500 });
                } finally {
                    clearTimeout(timeoutId);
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
