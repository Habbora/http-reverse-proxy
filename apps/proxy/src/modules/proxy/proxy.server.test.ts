import { afterAll, beforeAll, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import type { ProxyServer } from "./proxy.server";

const routeId = "assettest";
const publicHost = routeId + ".proxy.test";
const plainRouteId = "ordinary";
const plainHost = plainRouteId + ".proxy.test";
const asset = "/assets/main.js?version=ab%2Fcd";
const script = Buffer.from("window.appReady = true;");
const compressedScript = gzipSync(script);
const query = "?version=ab%2Fcd";
const sidecarRequests: string[] = [];
const compressedCss = gzipSync(Buffer.from("body { color: red; }"));
const sidecars = new Map([
    ["/assets/scripts/app.js.gz", compressedScript],
    ["/static/styles/app.css.gz", compressedCss],
]);

let origin: Bun.Server<undefined>;
let proxy: ProxyServer;

beforeAll(async () => {
    // Import after selecting an in-memory database so the test never opens the deployed route database.
    const previousDatabase = process.env.DB_FILE_NAME;
    process.env.DB_FILE_NAME = ":memory:";
    try {
        const { proxyRoutesCache } = await import("./proxy.service");
        const { ProxyServer } = await import("./proxy.server");
        origin = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
                const url = new URL(request.url);
                if (request.headers.get("host") !== origin.url.host) {
                    return new Response("Unknown asset or host", { status: 404 });
                }
                if (![publicHost, plainHost].includes(request.headers.get("x-forwarded-host") ?? "")) {
                    return new Response("Missing public host", { status: 400 });
                }
                if (url.pathname === "/api/link") return Response.json({ url: origin.url.origin + "/anything" });
                if (url.pathname + url.search !== asset) {
                    sidecarRequests.push(request.method + " " + url.pathname + url.search);
                    const file = sidecars.get(url.pathname);
                    if (file && url.search === query) {
                        return new Response(request.method === "HEAD" ? null : file, {
                            headers: { "Content-Type": "application/x-gzip", "Content-Length": String(file.length) },
                        });
                    }
                    if (url.pathname.endsWith(".gz")) return new Response("Missing gzip", { status: 404 });
                    return new Response("Original missing asset", { status: 404 });
                }
                switch (request.headers.get("accept-encoding")) {
                    case "gzip":
                        return new Response(compressedScript, { headers: { "Content-Encoding": "gzip" } });
                    case "identity":
                        return new Response(script);
                    default:
                        return new Response("Unsupported encoding", { status: 406 });
                }
            },
        });
        for (const id of [routeId, plainRouteId]) {
            proxyRoutesCache.set(id, {
                id, isActive: true, proxyName: id, targetUrl: origin.url.origin,
                rewriteLinks: false, originAliases: [], precompressedAssets: id === routeId,
            });
        }
        proxy = new ProxyServer(0, "proxy.test");
    } finally {
        if (previousDatabase === undefined) delete process.env.DB_FILE_NAME;
        else process.env.DB_FILE_NAME = previousDatabase;
    }
});

afterAll(async () => {
    await proxy?.stop();
    await origin?.stop(true);
    if (origin) {
        const { proxyRoutesCache } = await import("./proxy.service");
        proxyRoutesCache.delete(routeId);
        proxyRoutesCache.delete(plainRouteId);
    }
});

for (const encoding of ["gzip", "identity"] as const) {
    test(`forwards the upstream asset and its ${encoding} representation`, async () => {
        const response = await fetch(`http://127.0.0.1:${proxy.port}${asset}`, {
            headers: { Host: publicHost, "Accept-Encoding": encoding },
            decompress: false,
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(response.status).toBe(200);
        expect(response.headers.get("content-encoding")).toBe(encoding === "gzip" ? "gzip" : null);
        expect(bytes).toEqual(encoding === "gzip" ? compressedScript : script);
    });
}

function requestAsset(path: string, encoding: string, method = "GET", host = publicHost) {
    return fetch(`http://127.0.0.1:${proxy.port}${path}${query}`, {
        method,
        headers: { Host: host, "Accept-Encoding": encoding },
        decompress: false,
    });
}

for (const { path, type, bytes } of [
    { path: "/assets/scripts/app.js", type: /^(application|text)\/javascript\b/i, bytes: compressedScript },
    { path: "/static/styles/app.css", type: /^text\/css\b/i, bytes: compressedCss },
]) {
    for (const method of ["GET", "HEAD"]) {
        test(`${method} serves the precompressed ${path} to gzip clients`, async () => {
            sidecarRequests.length = 0;
            const response = await requestAsset(path, "deflate, gzip", method);
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toMatch(type);
            expect(response.headers.get("content-encoding")).toBe("gzip");
            expect(response.headers.get("vary")?.toLowerCase().split(/,\s*/)).toContain("accept-encoding");
            expect(Buffer.from(await response.arrayBuffer())).toEqual(method === "HEAD" ? Buffer.alloc(0) : bytes);
            expect(sidecarRequests).toEqual([method + " " + path + query, method + " " + path + ".gz" + query]);
        });
    }
}

for (const [method, path, encoding] of [
    ["GET", "/assets/scripts/app.js", "identity"],
    ["GET", "/assets/scripts/app.js", "gzip;q=0, *;q=1"],
    ["POST", "/assets/scripts/app.js", "gzip"],
    ["GET", "/api/status", "gzip"],
    ["GET", "/api/status.json", "gzip"],
] as const) {
    test(`${method} ${path} with ${encoding} keeps the original 404`, async () => {
        sidecarRequests.length = 0;
        const response = await requestAsset(path, encoding, method);
        expect(response.status).toBe(404);
        expect(await response.text()).toBe("Original missing asset");
        expect(sidecarRequests).toEqual([method + " " + path + query]);
    });
}

test("keeps the original 404 when the precompressed asset is missing too", async () => {
    const response = await requestAsset("/assets/scripts/missing.js", "gzip");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Original missing asset");
    expect(response.headers.get("content-encoding")).toBeNull();
});

test("a default route forwards a missing script once even when an archive exists", async () => {
    sidecarRequests.length = 0;
    const path = "/assets/scripts/app.js";
    const response = await requestAsset(path, "gzip", "GET", plainHost);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Original missing asset");
    expect(sidecarRequests).toEqual(["GET " + path + query]);
});

test("enabling precompressed assets alone leaves metadata URLs unchanged", async () => {
    const res = await requestAsset("/api/link", "gzip");
    expect(await res.json()).toEqual({ url: origin.url.origin + "/anything" });
});
