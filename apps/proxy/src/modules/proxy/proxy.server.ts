import { ProxyService } from "./proxy.service";
import { browserToDevice, deviceToBrowser, isMetadata, rewriteLocation, rewriteMetadata } from "./device-links";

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

function sanitizeRequestHeaders(headers: Headers, publicOrigin: string, target: URL) {
    const cleaned = stripHopByHopHeaders(headers);
    cleaned.delete("host");

    // Add X-Forwarded-* headers
    cleaned.set("x-forwarded-proto", new URL(publicOrigin).protocol.slice(0, -1));
    cleaned.set("x-forwarded-host", headers.get("host") || "");
    if (cleaned.get("origin") === publicOrigin) cleaned.set("origin", target.origin);
    const referer = cleaned.get("referer");
    if (referer?.startsWith(publicOrigin + "/")) cleaned.set("referer", target.origin + referer.slice(publicOrigin.length));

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
                const targetUrl = new URL(targetServer.replace(/\/$/, "") + url.pathname + url.search);
                const publicOrigin = req.headers.get("x-forwarded-proto") === "https"
                    ? "https://" + url.host : url.origin;

                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), TIMEOUT);

                try {
                    const headers = sanitizeRequestHeaders(req.headers, publicOrigin, targetUrl);
                    let requestBody: BodyInit | null = req.body;
                    const isFaceWrite = /^\/ISAPI\/(?:Intelligent\/FDLib|AccessControl\/Face[^/]*)\//i.test(url.pathname);
                    if (requestBody && isFaceWrite && (req.method === "POST" || req.method === "PUT") &&
                        isMetadata(headers) && !headers.has("content-encoding") &&
                        !headers.has("content-md5") && !headers.has("content-digest") && !headers.has("digest") &&
                        !/qop="?auth-int/i.test(headers.get("authorization") ?? "")) {
                        const length = headers.get("content-length");
                        const rewritten = rewriteMetadata(requestBody, headers, browserToDevice(targetUrl, publicOrigin));
                        // Embedded servers often require Content-Length for small JSON/XML registration requests.
                        requestBody = length !== null && Number(length) <= 128 * 1024
                            ? await new Response(rewritten).arrayBuffer() : rewritten;
                    }
                    const options = {
                        method: req.method,
                        headers,
                        body: requestBody,
                        signal: controller.signal,
                        redirect: "manual" as const,
                        decompress: false,
                    };
                    const response = await fetch(targetUrl, options);
                    if (response.status === 404 && (req.method === "GET" || req.method === "HEAD") &&
                        url.pathname.startsWith("/doc/") && /\.(js|css)$/.test(url.pathname)) {
                        return await deviceAssetResponse(response, targetUrl, options);
                    }

                    const responseHeaders = stripHopByHopHeaders(response.headers);
                    const outward = deviceToBrowser(targetUrl, publicOrigin);
                    rewriteLocation(responseHeaders, outward);
                    const metadata = /^\/ISAPI\//i.test(url.pathname) && isMetadata(responseHeaders);
                    const body = response.body && metadata && response.status !== 206 && !responseHeaders.has("content-range")
                        ? rewriteMetadata(response.body, responseHeaders, outward) : response.body;
                    return new Response(body, {
                        status: response.status,
                        headers: responseHeaders,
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
