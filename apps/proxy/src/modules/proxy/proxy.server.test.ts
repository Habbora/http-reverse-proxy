import { afterAll, beforeAll, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import type { ProxyServer } from "./proxy.server";

const routeId = "assettest";
const publicHost = routeId + ".proxy.test";
const asset = "/doc/js/hui_chunk.js?version=ab%2Fcd";
const script = Buffer.from("window.appReady = true;");
const compressedScript = gzipSync(script);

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
                if (url.pathname + url.search !== asset || request.headers.get("host") !== origin.url.host) {
                    return new Response("Unknown asset or host", { status: 404 });
                }
                if (request.headers.get("x-forwarded-host") !== publicHost) {
                    return new Response("Missing public host", { status: 400 });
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
