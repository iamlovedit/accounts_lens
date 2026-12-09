# Configuration

The application reads PostgreSQL from `ConnectionStrings:Postgres` and Redis from
`ConnectionStrings:Redis`. The committed `appsettings.json` intentionally omits
passwords. Supply local credentials with User Secrets or environment variables.
Compose reads `.env`; `dotnet run` does not load that file automatically. Set
User Secrets separately, using the same passwords and ports as Compose.

## Local development

1. Copy `.env.example` to `.env`, replace both placeholder passwords, and start the dependencies with `docker compose up -d postgres redis`.
2. Set the local secrets from the application project directory:

   ```powershell
   dotnet user-secrets set "ConnectionStrings:Postgres" "Host=localhost;Port=5432;Database=accounts-lens;Username=postgres;Password=<postgres-password>"
   dotnet user-secrets set "ConnectionStrings:Redis" "localhost:6379,password=<redis-password>"
   dotnet user-secrets set "Transport:WrappingKey" "$(openssl rand -base64 32)"
   dotnet user-secrets set "DevelopmentSeed:AdminEmail" "admin@example.com"
   dotnet user-secrets set "DevelopmentSeed:AdminPassword" "<local-password>"
   ```

3. The Development configuration enables the seeder, but it skips creation until
   both admin secrets are present. Staging and production never run the development seeder.

The frontend development origin is `http://localhost:5173`; add deployed frontend
origins to `Auth:TrustedOrigins`. State-changing requests still require a trusted
Origin and the session cookie remains HttpOnly, Secure, and SameSite protected.
Keep the Vite server on port 5173 (configured with `strictPort`) so this Origin
remains correct. Replace the example strings in `appsettings.Development.example.json`
when using it as a User Secrets reference; that file is not loaded automatically.

## Transport encryption

Set `Transport__WrappingKey` before upgrading. Generate a separate random 32-byte Base64 key and inject the same value on every replica. Startup rejects missing or invalid keys and reuse of the vault key. Rotate all replicas together. Old transport records become unusable and clients renegotiate. Protect historical AOF files and backups that may still contain unwrapped keys. See the [protocol](../specs/backend/transport.md) for proxy requirements, lifetime and IP limits.

## Deployment

For a fresh container, follow the [installation wizard](../README.md#首次部署).
Mount a persistent volume at `/app/data`. Back up the entire directory securely.
The wizard tests existing services and creates the first administrator. Only
installation endpoints run before Redis is available. Serve them over HTTPS,
preserve Host and Origin, and exclude request headers and bodies from logs.
The following instructions apply to externally managed credentials.

Provide complete connection strings through `ConnectionStrings__Postgres` and
`ConnectionStrings__Redis` in the deployment secret store. Do not put passwords in
tracked JSON files, `.env.example`, logs, or application diagnostics.
The process applies pending EF Core migrations before it begins serving HTTP.

The login endpoint is limited to five requests per client IP per minute by default.
Override `RateLimit__LoginPermitLimit` and `RateLimit__LoginWindowSeconds` when a
deployment needs different values. An unconfigured proxy causes all clients to
share the proxy's address.

### Passkeys

Set `Passkeys__Origin=https://accounts.example.com` to the exact public browser
origin, including a non-default port if present, without a trailing slash. Development
defaults to the Vite origin `http://localhost:5173`. Override `Passkeys:Origin`
when using another local port. Restart the API after changing configuration.
Leaving this unset disables enrollment and authentication with passkeys.

The hostname becomes the WebAuthn RP ID. Keep it stable across deployments.
Use a browser supporting the WebAuthn JSON methods. Sign in with your password,
open the profile dialog (个人主页) from the sidebar or drawer, and add a passkey
under Password Management (密码管理). Adding or removing a key requires your site
password. Removing a binding leaves the device copy intact.
Keep password access for recovery and domain changes. A new login always starts
with the vault locked. Either verification method grants five minutes in that session.

### Account vault

Set `Vault:Key` in User Secrets for local development or inject `Vault__Key`
through the deployment secret store. For a new vault, generate 32 random bytes
privately and encode them as Base64. Use the same key across all API instances
and restarts. Keep the key backup separate from PostgreSQL. Without a key,
authenticated vault requests return 503. An invalid key prevents startup.

Site login TOTP also uses this key. Keep it available wherever password login
is served after users enroll. See [Login TOTP](../specs/features/login-totp.md).

When upgrading, copy the original `Vault:Keys:<key-id>` value used to encrypt
existing credentials and write receipts into `Vault:Key` (`Vault__Key` in
deployment), then remove the legacy settings. The existing ciphertext can be
read with that key as stored. If the database contains records encrypted with
different key material, consolidate the retained records under a single key
before switching. Restoring a backup requires the key used to encrypt it.

Stop older API instances before the upgrade. The startup migration drops
`key_id` from both vault tables and preserves existing ciphertext and receipts.
To return to the previous single-key release, roll back the database migration
before starting that release with the original `Vault__Key`.

Use TLS at the serving ingress.
The vault API and its behavior are specified in [specs/features/vault.md](../specs/features/vault.md).

### Trusted reverse proxies

Forwarding is disabled by default. Enable it only with the addresses of the actual
proxies that connect to the application. Example for a single local Nginx instance:

```json
{
  "ReverseProxy": {
    "Enabled": true,
    "ForwardLimit": 1,
    "KnownProxies": ["127.0.0.1", "::1"],
    "KnownNetworks": []
  }
}
```

For a container deployment, replace these addresses with the actual proxy IP or a
narrow proxy subnet in `KnownNetworks` (CIDR, such as `192.0.2.0/24`; use your own
network). Configuration rejects an enabled empty trust list, malformed entries,
wildcard addresses, `/0` networks and hop limits outside 1–10. Environment variables
use `ReverseProxy__Enabled`, `ReverseProxy__ForwardLimit`,
`ReverseProxy__KnownProxies__0` and `ReverseProxy__KnownNetworks__0`.

Only `X-Forwarded-For` and `X-Forwarded-Proto` are accepted. Forwarding runs before
Origin validation and IP rate limiting. The original Host is retained; configure
the proxy to preserve it. At the public ingress, overwrite user-supplied forwarding
headers. A single Nginx ingress can use:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:5142;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

For multiple trusted hops, configure every proxy/subnet and set `ForwardLimit` to
the actual hop count. The public ingress overwrites incoming headers; subsequent
trusted proxies append client addresses and retain the original protocol. Unknown
intermediate proxies stop further processing. Do not enable
`ASPNETCORE_FORWARDEDHEADERS_ENABLED`; use the explicit settings above.
`Auth:TrustedOrigins` is independent and still needs deployed frontend origins.

For request validation and error mapping, see the [API contract](../specs/backend/api-design.md).

### Idempotency upgrades

Drain in-flight writes before switching from the old two-key lock to single-record
reservations. Avoid mixing the two implementations. Existing results retain their
TTL. Requests with repeated query parameters may compare differently until earlier
results expire. The vault keeps its existing database receipt format and query ordering. See the [API contract](../specs/backend/api-design.md#http-幂等请求边界).

## Integration tests

Provide `ACCOUNTS_LENS_TEST_POSTGRES` pointing to a dedicated PostgreSQL 17+ instance
where temporary databases may be created and dropped. Provide
`ACCOUNTS_LENS_TEST_REDIS` for process tests (defaults to `localhost:6379`). Use isolated
test instances for both dependencies.

For local Docker port mappings, use `Host=127.0.0.1` in the PostgreSQL test
connection and `127.0.0.1:6379` for Redis. Explicit IPv4 avoids localhost DNS/IPv6
fallback consuming the one-second deadline in the stalled-probe test.
