# Environment Variables

## Example

API_PORT=3001
PROXY_PORT=4000

## Per-route forwarding options

By default, the proxy streams request and response bodies directly between the client and the configured upstream. For absolute `Location` and `Content-Location` headers pointing to the upstream, it translates the origin to the public origin of the route.

Set forwarding options when creating or editing a route in the dashboard, or send them in the JSON body of `POST /proxy` or `PUT /proxy/:id`. A partial update can enable these features on an existing route.

```json
{"rewriteLinks":true,"originAliases":["http://internal.example:8080"],"precompressedAssets":true}
```

- `rewriteLinks` enables translation of absolute URLs in supported JSON, XML, HTML and plain text bodies. Links to the configured upstream or one of its aliases use the public origin in responses. On the way upstream, links to the public origin use the configured target. Uploads and binary content stream through directly.
- `originAliases` lists additional HTTP(S) origins owned by this route for link translation. Include the scheme, host and optional port. Enable `rewriteLinks` to use these aliases.
- `precompressedAssets` enables a second upstream request for a matching `.js.gz` or `.css.gz` when a `GET` or `HEAD` for the original file returns `404` and the client accepts gzip.

Both switches default to `false`, and aliases default to an empty list. Each change applies to the selected route when saved and persists in the proxy database.
