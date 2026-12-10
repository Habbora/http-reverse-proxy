import { afterAll, beforeAll, expect, test } from "bun:test";
import { gzipSync, gunzipSync } from "node:zlib";
import type { ProxyServer } from "./proxy.server";

const routeId = "linktest";
const publicHost = routeId + ".proxy.test";
const publicOrigin = "https://" + publicHost;
const mediaPath = "/LOCALS/pic/example.jpg@WEB42?token=fake%2Bfixture%2Fvalue&v=1";
const deviceLink = "http://192.168.123.45:5002" + mediaPath;
const externalLink = "https://docs.example.org" + mediaPath;
const recordPath = "/ISAPI/Intelligent/FDLib/FaceDataRecord";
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
                    case "/ISAPI/photo/list":
                        return Response.json({ photos: [{ url: deviceLink }], help: externalLink });
                    case "/ISAPI/photo/gzip": {
                        const body = gzipSync(JSON.stringify({ url: deviceLink }));
                        return new Response(body, { headers: {
                            "Content-Type": "application/json",
                            "Content-Encoding": "gzip",
                            "Content-Length": String(body.length),
                        } });
                    }
                    case "/ISAPI/photo/escaped":
                        return new Response(JSON.stringify({ url: deviceLink }).replaceAll("/", "\\/"), {
                            headers: { "Content-Type": "application/json" },
                        });
                    case "/ISAPI/photo/chunked": {
                        const xml = "<url>" + deviceLink.replace("&", "&amp;") + "</url>";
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
                    case "/ISAPI/photo/xml":
                        return new Response("<pictureURL>" + deviceLink.replace("&", "&amp;") + "</pictureURL>", {
                            headers: { "Content-Type": "application/xml; charset=utf-8" },
                        });
                    case "/ISAPI/photo/redirect":
                        return Response.redirect(deviceLink, 307);
                    case recordPath: {
                        if (req.method !== "PUT" || url.search !== "?format=json") {
                            return new Response(null, { status: 400 });
                        }
                        const record = await req.json() as { faceURL: string; note: string };
                        if (record.faceURL !== origin.url.origin + mediaPath || record.note !== "teste") {
                            return new Response(null, { status: 422 });
                        }
                        return new Response(null, { status: 204 });
                    }
                    case "/ISAPI/photo/upload":
                        if (req.method !== "POST" || req.headers.get("content-type") !== multipartType ||
                            !Buffer.from(await req.arrayBuffer()).equals(multipart)) {
                            return new Response("Multipart changed", { status: 400 });
                        }
                        if (req.headers.get("origin") !== origin.url.origin ||
                            req.headers.get("referer") !== origin.url.origin + "/doc/index.html?test=1") {
                            return new Response("Browser origin mismatch", { status: 403 });
                        }
                        return new Response(null, { status: 201, headers: { Location: deviceLink } });
                    default:
                        return new Response(null, { status: 404 });
                }
            },
        });
        proxyRoutesCache.set(routeId, {
            id: routeId, proxyName: "Test device", targetUrl: origin.url.origin, isActive: true,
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
    if (origin) (await import("./proxy.service")).proxyRoutesCache.delete(routeId);
});

function request(path: string, options: RequestInit & { decompress?: boolean } = {}) {
    const headers = new Headers(options.headers);
    headers.set("Host", publicHost);
    headers.set("X-Forwarded-Proto", "https");
    return fetch("http://127.0.0.1:" + proxy.port + path, { ...options, headers, redirect: "manual" });
}

test("JSON photo URLs open through the same public origin and preserve the signed query", async () => {
    const res = await request("/ISAPI/photo/list");
    const list = await res.json() as { photos: Array<{ url: string }>, help: string };
    expect(list.help).toBe(externalLink);
    const link = new URL(list.photos[0]!.url);
    expect(link.href).toBe(publicOrigin + mediaPath);
    const photo = await request(link.pathname + link.search);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(bytes);
});

test("XML responses keep query escaping while rewriting the device URL", async () => {
    const res = await request("/ISAPI/photo/xml");
    expect(await res.text()).toBe("<pictureURL>" + publicOrigin + mediaPath.replace("&", "&amp;") + "</pictureURL>");
});

test("redirect points to the public photo path", async () => {
    const res = await request("/ISAPI/photo/redirect");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(publicOrigin + mediaPath);
});

test("compressed JSON reaches the browser with a coherent encoding and content length", async () => {
    const res = await request("/ISAPI/photo/gzip", {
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
    const res = await request("/ISAPI/photo/escaped");
    expect((await res.json() as { url: string }).url).toBe(publicOrigin + mediaPath);
});

test("the device authority may span two chunks of the upstream XML stream", async () => {
    const res = await request("/ISAPI/photo/chunked");
    expect(await res.text()).toBe("<url>" + publicOrigin + mediaPath.replace("&", "&amp;") + "</url>");
});

test("PUT registration translates the public faceURL back to the configured device", async () => {
    const res = await request(recordPath + "?format=json", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ faceURL: publicOrigin + mediaPath, note: "teste" }),
    });
    expect(res.status).toBe(204);
});

test("multipart registration reaches the device intact with its origin and referer", async () => {
    const res = await request("/ISAPI/photo/upload", {
        method: "POST",
        headers: {
            "Content-Type": multipartType,
            Origin: publicOrigin,
            Referer: publicOrigin + "/doc/index.html?test=1",
        },
        body: multipart,
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe(publicOrigin + mediaPath);
});
