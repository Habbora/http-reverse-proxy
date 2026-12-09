import { afterAll, beforeAll, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import type { ProxyServer } from "./proxy.server";

const routeId = "assettest";
const publicHost = routeId + ".proxy.test";
const asset = "/doc/js/hui_chunk.js?version=ab%2Fcd";
const script = Buffer.from("window.appReady = true;");
const compressedScript = gzipSync(script);
const query = "?version=ab%2Fcd";
const sidecarRequests: string[] = [];
const compressedCss = gzipSync(Buffer.from("body { color: red; }"));
const sidecars = new Map([
    ["/doc/js/app.js.gz", compressedScript],
    ["/doc/css/app.css.gz", compressedCss],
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
                if (request.headers.get("x-forwarded-host") !== publicHost) {
                    return new Response("Missing public host", { status: 400 });
                }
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
        proxyRoutesCache.set(routeId, {
            id: routeId, isActive: true, proxyName: "Test device", targetUrl: origin.url.origin,
        });
        proxy = new ProxyServer(0, "proxy.test");
    } finally {
        if (previousDatabase === undefined) delete process.env.DB_FILE_NAME;
        else process.env.DB_FILE_NAME = previousDatabase;
    }
});

afterAll(async () => {
    await proxy?.stop();
    await origin?.stop(true);
    if (origin) (await import("./proxy.service")).proxyRoutesCache.delete(routeId);
});

for (const encoding of ["gzip", "identity"] as const) {
    test(`forwards the device asset and its ${encoding} representation`, async () => {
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

function requestAsset(path: string, encoding: string, method = "GET") {
    return fetch(`http://127.0.0.1:${proxy.port}${path}${query}`, {
        method,
        headers: { Host: publicHost, "Accept-Encoding": encoding },
        decompress: false,
    });
}

for (const { path, type, bytes } of [
    { path: "/doc/js/app.js", type: /^(application|text)\/javascript\b/i, bytes: compressedScript },
    { path: "/doc/css/app.css", type: /^text\/css\b/i, bytes: compressedCss },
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
    ["GET", "/doc/js/app.js", "identity"],
    ["GET", "/doc/js/app.js", "gzip;q=0, *;q=1"],
    ["POST", "/doc/js/app.js", "gzip"],
    ["GET", "/api/status", "gzip"],
    ["GET", "/api/status.js", "gzip"],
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
    const response = await requestAsset("/doc/js/missing.js", "gzip");
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Original missing asset");
    expect(response.headers.get("content-encoding")).toBeNull();
});
