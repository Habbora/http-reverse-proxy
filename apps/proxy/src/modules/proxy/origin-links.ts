type OriginRule = { base: string; replacement: string };
type LinkMap = {
    rules: Map<string, OriginRule>;
    source: URL;
    lookahead: number;
};

export function outwardLinks(target: URL, publicOrigin: string, aliases: readonly string[]): LinkMap {
    const base = target.pathname.replace(/\/$/, "");
    const rules = new Map<string, OriginRule>();
    for (const alias of aliases) rules.set(alias, { base: "", replacement: publicOrigin });
    rules.set(target.origin, { base, replacement: publicOrigin });
    // Maximum HTTP authority plus a possibly slash-escaped mount path and one delimiter.
    return { rules, source: target, lookahead: 300 + 2 * base.length };
}

export function inwardLinks(target: URL, publicOrigin: string): LinkMap {
    const replacement = target.origin + target.pathname.replace(/\/$/, "");
    return { rules: new Map([[publicOrigin, { base: "", replacement }]]), source: new URL(publicOrigin), lookahead: 300 };
}

// Match URL starts in quoted attributes/values, XML text and plain text. Skip nested
// query parameters and userinfo. Leave everything after the matched mount prefix byte-for-byte intact.
const authority = /(?<![^"'>(\[\s])https?:(?:\/\/|\\\/\\\/)(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?/gi;
function endsPrefix(text: string, index: number) {
    return index === text.length || /[/?#"'<>\s)\]]/.test(text.charAt(index)) || text.startsWith("\\/", index);
}

function translate(text: string, start: number, limit: number, map: LinkMap) {
    let position = start;
    let output = "";
    authority.lastIndex = start;
    for (let match; (match = authority.exec(text)) && match.index < limit;) {
        const end = authority.lastIndex;
        if (!endsPrefix(text, end)) continue;
        const raw = match[0];
        const escaped = raw.includes("\\/");
        const origin = URL.parse(escaped ? raw.replaceAll("\\/", "/") : raw)?.origin;
        const rule = origin && map.rules.get(origin);
        if (!rule) continue;
        const base = escaped ? rule.base.replaceAll("/", "\\/") : rule.base;
        if (!text.startsWith(base, end) || !endsPrefix(text, end + base.length)) continue;
        output += text.slice(position, match.index);
        output += escaped ? rule.replacement.replaceAll("/", "\\/") : rule.replacement;
        position = authority.lastIndex = end + base.length;
    }
    const end = Math.max(position, limit);
    return { output: output + text.slice(position, end), end };
}

export function rewriteLocation(headers: Headers, map: LinkMap) {
    for (const name of ["location", "content-location"]) {
        const value = headers.get(name);
        if (!value) continue;
        if (value.startsWith("/") && !value.startsWith("//") && map.source.pathname === "/") continue;
        const source = value.startsWith("//") ? map.source.protocol + value
            : value.startsWith("/") ? map.source.origin + value : value;
        // A header is one URI reference. Do not search for links within its query or fragment.
        if (!/^https?:\/\//i.test(source)) continue;
        const rewritten = translate(source, 0, 1, map);
        if (rewritten.end > 1) headers.set(name, rewritten.output + source.slice(rewritten.end));
    }
}

export function isMetadata(headers: Headers) {
    const type = headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    return /^(?:application|text)\/(?:[a-z0-9.+-]+\+)?(?:json|xml)$/.test(type) || type === "text/plain" || type === "text/html";
}

// Keep a bounded overlap across chunks. latin1 maps bytes one-to-one so only the
// replaced ASCII prefix changes even when a multibyte character spans chunks.
function linkStream(map: LinkMap) {
    let pending = "";
    let previous = "";
    return new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
            const text = previous + pending + Buffer.from(chunk).toString("latin1");
            // Only matches starting before the cutoff have enough lookahead to decide conclusively.
            const limit = Math.max(previous.length, text.length - map.lookahead);
            const { output, end } = translate(text, previous.length, limit, map);
            pending = text.slice(end);
            if (output) {
                controller.enqueue(Buffer.from(output, "latin1"));
                previous = text.charAt(end - 1);
            }
        },
        flush(controller) {
            const text = previous + pending;
            if (pending) controller.enqueue(Buffer.from(translate(text, previous.length, text.length, map).output, "latin1"));
        },
    });
}

export function rewriteMetadata(body: ReadableStream<Uint8Array<ArrayBuffer>>, headers: Headers, map: LinkMap) {
    const encoding = headers.get("content-encoding")?.trim().toLowerCase();
    const format = encoding === "br" ? "brotli" : encoding;
    if (format && !["identity", "gzip", "deflate", "brotli", "zstd"].includes(format)) return body;
    // Keep the client's negotiated encoding.
    const compressed = format && format !== "identity" ? format as CompressionFormat : undefined;
    const plain = compressed ? body.pipeThrough(new DecompressionStream(compressed)) : body;
    const rewritten = plain.pipeThrough(linkStream(map));
    for (const name of ["content-length", "etag", "content-md5", "digest", "content-digest", "repr-digest", "accept-ranges"]) {
        headers.delete(name);
    }
    return compressed ? rewritten.pipeThrough(new CompressionStream(compressed)) : rewritten;
}
