import { afterAll, beforeAll, expect, test } from "bun:test";
import { gzipSync, gunzipSync } from "node:zlib";
import type { ProxyServer } from "./proxy.server";

const routeId = "linktest";
const plainRouteId = "plainlinktest";
const mountRouteId = "mounttest";
const publicHost = routeId + ".proxy.test";
const plainHost = plainRouteId + ".proxy.test";
const mountHost = mountRouteId + ".proxy.test";
const publicOrigin = "https://" + publicHost;
const mediaPath = "/blob/file@v42?token=fake%2Bfixture%2Fvalue&v=1";
const originAlias = "http://192.168.123.45:5002";
const aliasLink = originAlias + mediaPath;
const externalLink = "https://docs.example.org" + mediaPath;
const otherLanLink = "http://192.168.123.46:5002" + mediaPath;
const signedExternalLink = "https://example.org/asset?signature=123&next=" + aliasLink;
const compressedJson = gzipSync(JSON.stringify({ url: aliasLink }));
const recordPath = "/records/current";
const bytes = Buffer.from([0xff, 0xd8, 0x00, 0x2f, 0x80, 0xff, 0xd9]);
const boundary = "proxy-fixture-boundary";
const multipartType = "multipart/form-data; boundary=" + boundary;
const multipart = Buffer.concat([
    Buffer.from("--" + boundary + '\r\nContent-Disposition: form-data; name="photo"; filename="test.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),
    bytes,
    Buffer.from("\r\n--" + boundary + "--\r\n"),
]);

let origin: Bun.Server<undefined>;
let proxy: ProxyServer;

beforeAll(async () => {
    const savedDatabase = process.env.DB_FILE_NAME;
    process.env.DB_FILE_NAME = ":memory:";
    try {
        const { proxyRoutesCache } = await import("./proxy.service");
        const { ProxyServer } = await import("./proxy.server");
        origin = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            async fetch(req) {
                const url = new URL(req.url);
                if (url.pathname + url.search === mediaPath) {
                    return new Response(bytes, { headers: { "Content-Type": "image/jpeg" } });
                }
                switch (url.pathname) {
                    case "/api/resources/list":
                        return Response.json({
                            resources: [{ url: aliasLink }], help: externalLink,
                            anotherService: otherLanLink, signed: signedExternalLink,
                        });
                    case "/mount/collection":
                        if (req.method === "PATCH") return new Response(await req.arrayBuffer());
                        return Response.json({
                            url: origin.url.origin + "/mount" + mediaPath,
                            sibling: origin.url.origin + "/mount-other/foreign",
                        });
                    case "/ui":
                        return new Response('<a href="' + aliasLink + '">Open</a>', { headers: { "Content-Type": "text/html" } });
                    case "/api/resources/gzip": {
                        return new Response(compressedJson, { headers: {
                            "Content-Type": "application/json",
                            "Content-Encoding": "gzip",
                            "Content-Length": String(compressedJson.length),
                            ETag: '"stable-origin-tag"',
                        } });
                    }
                    case "/api/resources/escaped":
                        return new Response(JSON.stringify({ url: aliasLink }).replaceAll("/", "\\/"), {
                            headers: { "Content-Type": "application/json" },
                        });
                    case "/api/resources/chunked": {
                        const xml = "<url>" + aliasLink.replace("&", "&amp;") + "</url>";
                        const splitAt = xml.indexOf("123.45");
                        const stream = new ReadableStream({
                            async start(controller) {
                                controller.enqueue(Buffer.from(xml.slice(0, splitAt)));
                                await Bun.sleep(20);
                                controller.enqueue(Buffer.from(xml.slice(splitAt)));
                                controller.close();
                            },
                        });
                        return new Response(stream, { headers: { "Content-Type": "application/xml" } });
                    }
                    case "/api/resources/xml":
                        return new Response("<resourceUrl>" + aliasLink.replace("&", "&amp;") + "</resourceUrl>", {
                            headers: { "Content-Type": "application/xml; charset=utf-8" },
                        });
                    case "/api/resources/redirect":
                        return Response.redirect(aliasLink, 307);
                    case "/move":
                        return Response.redirect(origin.url.origin + mediaPath, 302);
                    case "/echo":
                        return new Response(await req.arrayBuffer(), { headers: { "Content-Type": "application/octet-stream" } });
                    case recordPath: {
                        if (req.method !== "PUT" || url.search !== "?format=json") {
                            return new Response(null, { status: 400 });
                        }
                        const record = await req.json() as { resourceUrl: string; note: string };
                        if (record.resourceUrl !== origin.url.origin + mediaPath || record.note !== "teste") {
                            return new Response(null, { status: 422 });
                        }
                        return new Response(null, { status: 204 });
                    }
                    case "/api/resources/upload":
                        if (req.method !== "POST" || req.headers.get("content-type") !== multipartType ||
                            !Buffer.from(await req.arrayBuffer()).equals(multipart)) {
                            return new Response("Multipart changed", { status: 400 });
                        }
                        if (req.headers.get("origin") !== origin.url.origin ||
                            req.headers.get("referer") !== origin.url.origin + "/ui/index.html?test=1") {
                            return new Response("Browser origin mismatch", { status: 403 });
                        }
                        return new Response(null, { status: 201, headers: { Location: aliasLink } });
                    default:
                        return new Response(null, { status: 404 });
                }
            },
        });
        const defaults = { targetUrl: origin.url.origin, isActive: true, rewriteLinks: false, originAliases: [], precompressedAssets: false };
        proxyRoutesCache.set(routeId, {
            ...defaults, id: routeId, proxyName: routeId, rewriteLinks: true, originAliases: [originAlias],
        });
        proxyRoutesCache.set(plainRouteId, { ...defaults, id: plainRouteId, proxyName: plainRouteId });
        proxyRoutesCache.set(mountRouteId, {
            ...defaults, id: mountRouteId, proxyName: mountRouteId, targetUrl: origin.url.origin + "/mount", rewriteLinks: true,
        });
        proxy = new ProxyServer(0, "proxy.test");
    } finally {
        if (savedDatabase === undefined) delete process.env.DB_FILE_NAME;
        else process.env.DB_FILE_NAME = savedDatabase;
    }
});

afterAll(async () => {
    await proxy?.stop();
    await origin?.stop(true);
    if (origin) {
        const { proxyRoutesCache } = await import("./proxy.service");
        proxyRoutesCache.delete(routeId);
        proxyRoutesCache.delete(plainRouteId);
        proxyRoutesCache.delete(mountRouteId);
    }
});

function request(path: string, options: RequestInit & { decompress?: boolean } = {}, host = publicHost) {
    const headers = new Headers(options.headers);
    headers.set("Host", host);
    headers.set("X-Forwarded-Proto", "https");
    return fetch("http://127.0.0.1:" + proxy.port + path, { ...options, headers, redirect: "manual" });
}

test("JSON resource URLs open through the same public origin and preserve the signed query", async () => {
    const res = await request("/api/resources/list");
    const list = await res.json() as { resources: Array<{ url: string }>, help: string, anotherService: string, signed: string };
    expect(list.help).toBe(externalLink);
    expect(list.anotherService).toBe(otherLanLink);
    expect(list.signed).toBe(signedExternalLink);
    const link = new URL(list.resources[0]!.url);
    expect(link.href).toBe(publicOrigin + mediaPath);
    const photo = await request(link.pathname + link.search);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(bytes);
});

test("HTML links use the current public origin on routes with rewriting enabled", async () => {
    const res = await request("/ui");
    expect(await res.text()).toBe('<a href="' + publicOrigin + mediaPath + '">Open</a>');
});

test("XML responses keep query escaping while rewriting the upstream URL", async () => {
    const res = await request("/api/resources/xml");
    expect(await res.text()).toBe("<resourceUrl>" + publicOrigin + mediaPath.replace("&", "&amp;") + "</resourceUrl>");
});

test("redirect points to the public resource path", async () => {
    const res = await request("/api/resources/redirect");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(publicOrigin + mediaPath);
});

test("compressed JSON reaches the browser with a coherent encoding and content length", async () => {
    const res = await request("/api/resources/gzip", {
        headers: { "Accept-Encoding": "gzip" }, decompress: false,
    });
    const body = Buffer.from(await res.arrayBuffer());
    const encoding = res.headers.get("content-encoding");
    expect([null, "identity", "gzip"]).toContain(encoding);
    const length = res.headers.get("content-length");
    if (length !== null) expect(Number(length)).toBe(body.length);
    const text = (encoding === "gzip" ? gunzipSync(body) : body).toString();
    expect(JSON.parse(text).url).toBe(publicOrigin + mediaPath);
});

test("JSON with escaped URL separators still gives the browser a public URL", async () => {
    const res = await request("/api/resources/escaped");
    expect((await res.json() as { url: string }).url).toBe(publicOrigin + mediaPath);
});

test("the upstream authority may span two chunks of the upstream XML stream", async () => {
    const res = await request("/api/resources/chunked");
    expect(await res.text()).toBe("<url>" + publicOrigin + mediaPath.replace("&", "&amp;") + "</url>");
});

test("PUT registration translates the public resourceUrl back to the configured upstream", async () => {
    const res = await request(recordPath + "?format=json", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resourceUrl: publicOrigin + mediaPath, note: "teste" }),
    });
    expect(res.status).toBe(204);
});

test("multipart registration reaches the upstream intact with its origin and referer", async () => {
    const res = await request("/api/resources/upload", {
        method: "POST",
        headers: {
            "Content-Type": multipartType,
            Origin: publicOrigin,
            Referer: publicOrigin + "/ui/index.html?test=1",
        },
        body: multipart,
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe(publicOrigin + mediaPath);
});

test("a default route preserves compressed metadata bytes and entity headers", async () => {
    const res = await request("/api/resources/gzip", {
        headers: { "Accept-Encoding": "gzip" }, decompress: false,
    }, plainHost);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("etag")).toBe('"stable-origin-tag"');
    expect(Number(res.headers.get("content-length"))).toBe(compressedJson.length);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(compressedJson);
});

test("a default route forwards JSON request bytes without rewriting its public origin", async () => {
    const payload = JSON.stringify({ resourceUrl: "https://" + plainHost + mediaPath });
    const res = await request("/echo", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: payload,
    }, plainHost);
    expect(await res.text()).toBe(payload);
});

test("a default route rewrites its own redirect and preserves other routes' aliases", async () => {
    const own = await request("/move", {}, plainHost);
    expect(own.status).toBe(302);
    expect(own.headers.get("location")).toBe("https://" + plainHost + mediaPath);
    const unrelated = await request("/api/resources/redirect", {}, plainHost);
    expect(unrelated.headers.get("location")).toBe(aliasLink);
});

test("a mounted upstream rewrites its own base path without consuming sibling paths", async () => {
    const res = await request("/collection", {}, mountHost);
    expect(await res.json()).toEqual({
        url: "https://" + mountHost + mediaPath,
        sibling: origin.url.origin + "/mount-other/foreign",
    });
    const body = JSON.stringify({ url: "https://" + mountHost + mediaPath });
    const echo = await request("/collection", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body,
    }, mountHost);
    expect(await echo.text()).toBe(JSON.stringify({ url: origin.url.origin + "/mount" + mediaPath }));
});
