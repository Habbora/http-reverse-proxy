// The authority is the only part we replace. Never parse or reserialize a signed photo path/query.
const photoPrefix = /(^|["'>\s\[])(https?:(?:\/\/|\\\/\\\/)(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{1,45}\])(?::[0-9]{1,5})?)((?:\\?\/)LOCALS(?:\\?\/)pic(?:\\?\/))/gi;
const privateIPv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
type MapOrigin = (origin: URL) => string | undefined;

export function deviceToBrowser(device: URL, publicOrigin: string): MapOrigin {
    return url => {
        const localPhotoHost = /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) && privateIPv4.test(url.hostname);
        if (url.origin === device.origin || localPhotoHost) return publicOrigin;
    };
}

export function browserToDevice(device: URL, publicOrigin: string): MapOrigin {
    return url => url.origin === publicOrigin ? device.origin : undefined;
}

function rewriteLinks(text: string, mapOrigin: MapOrigin) {
    return text.replace(photoPrefix, (match, boundary: string, authority: string, path: string) => {
        const unescaped = authority.replaceAll("\\/", "/");
        const url = URL.parse(unescaped);
        const replacement = url && mapOrigin(url);
        if (!replacement) return match;
        return boundary + (unescaped === authority ? replacement : replacement.replaceAll("/", "\\/")) + path;
    });
}

export function rewriteLocation(headers: Headers, mapOrigin: MapOrigin) {
    for (const name of ["location", "content-location"]) {
        const value = headers.get(name);
        if (value) headers.set(name, rewriteLinks(value, mapOrigin));
    }
}

export function isMetadata(headers: Headers) {
    const type = headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    return /^(?:application|text)\/(?:[a-z0-9.+-]+\+)?(?:json|xml)$/.test(type) || type === "text/plain";
}

// Only retain the start of a possible URL at a chunk boundary. latin1 maps each input byte
// to one character so passing UTF-8 or escaped XML/JSON through never changes other bytes.
function linkStream(mapOrigin: MapOrigin) {
    let pending = "";
    let previous = "";
    return new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
            const text = previous + pending + Buffer.from(chunk).toString("latin1");
            // 320 covers scheme, DNS/IPv6 host, port and the photo directory, even with escaped slashes.
            const partial = /(?:^|["'>\s\[])(h[^\s"'<>\[]{0,319})$/i.exec(text);
            pending = partial?.[1] ?? "";
            const end = text.length - pending.length;
            if (end > previous.length) {
                const output = rewriteLinks(text.slice(0, end), mapOrigin).slice(previous.length);
                controller.enqueue(Buffer.from(output, "latin1"));
                previous = /["'>\s\[]/.test(text[end - 1]!) ? " " : "!";
            }
        },
        flush(controller) {
            if (pending) controller.enqueue(Buffer.from(rewriteLinks(previous + pending, mapOrigin).slice(previous.length), "latin1"));
        },
    });
}

export function rewriteMetadata(body: ReadableStream<Uint8Array<ArrayBuffer>>, headers: Headers, mapOrigin: MapOrigin) {
    const encoding = headers.get("content-encoding")?.trim().toLowerCase();
    const format = encoding === "br" ? "brotli" : encoding;
    if (format && !["identity", "gzip", "deflate", "brotli", "zstd"].includes(format)) return body;
    // Keep the negotiated encoding while replacing only photo URLs in structured metadata.
    const compressed = format && format !== "identity" ? format as CompressionFormat : undefined;
    const plain = compressed ? body.pipeThrough(new DecompressionStream(compressed)) : body;
    const rewritten = plain.pipeThrough(linkStream(mapOrigin));
    for (const name of ["content-length", "etag", "content-md5", "digest", "content-digest", "repr-digest", "accept-ranges"]) {
        headers.delete(name);
    }
    return compressed ? rewritten.pipeThrough(new CompressionStream(compressed)) : rewritten;
}
