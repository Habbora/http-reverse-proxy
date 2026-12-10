# Environment Variables

## Example

API_PORT=3001
PROXY_PORT=4000

## Per-route forwarding options

New routes translate internal links by default. Disable `rewriteLinks` on a route to stream all request and response bodies directly. The proxy also translates absolute `Location` and `Content-Location` headers pointing to the upstream to the public origin of the route.

Set forwarding options when creating or editing a route in the dashboard, or send them in the JSON body of `POST /proxy` or `PUT /proxy/:id`. A partial update can enable these features on an existing route.

```json
{"rewriteLinks":true,"originAliases":["http://internal.example:8080"],"precompressedAssets":true}
```

- `rewriteLinks` enables translation of absolute URLs in supported JSON, XML, HTML and plain text bodies. Links to the configured upstream or one of its aliases use the public origin in responses. On the way upstream, links to the public origin use the configured target. Uploads and binary content stream through directly.
- `originAliases` lists additional HTTP(S) origins owned by this route for link translation. Include the scheme, host and optional port. Enable `rewriteLinks` to use these aliases.
- `precompressedAssets` enables a second upstream request for a matching `.js.gz` or `.css.gz` when a `GET` or `HEAD` for the original file returns `404` and the client accepts gzip.

The creation API defaults `rewriteLinks` to `true`, `precompressedAssets` to `false` and aliases to an empty list. Migration `0002` enables link translation once for existing routes. Later edits persist across restarts, including an explicit `rewriteLinks: false`.
