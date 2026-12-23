# local-ingress

One HTTPS reverse proxy per machine, shared by every repo, that serves each devcontainer at its own `https://<worktree>.<repo>.localhost` through Docker labels.

`local-ingress` gives every worktree's app a URL like production's, over HTTPS with a certificate the browser trusts. A container joins by adding Docker labels with its host name, and the proxy routes requests for that name to it. Since each worktree has its own origin, cookies, storage and OAuth redirect URIs don't collide between worktrees.

Browsers resolve `*.localhost` to loopback themselves ([RFC 6761](https://www.rfc-editor.org/rfc/rfc6761#section-6.3)), so there's no DNS or `/etc/hosts` to edit, and nothing to install on the host beyond Docker. It isn't tied to OrbStack or Docker Desktop.

Certificates come from a certificate authority (CA) created on this machine and kept in a Docker volume. You trust its root once, and a certificate for each host is issued and renewed automatically.

The proxy is [Caddy](https://caddyserver.com/) through [caddy-docker-proxy](https://github.com/lucaslorentz/caddy-docker-proxy), and containers use caddy-docker-proxy's label format as it is. It only listens on `127.0.0.1` and `::1`, so other machines can't reach it.

It is private and not a package, just a Docker image and compose project started by [`ensure`](ensure).

## Contents

- [Starting it](#starting-it)
- [Trusting the CA](#trusting-the-ca)
- [Joining from a container](#joining-from-a-container)
- [How it routes](#how-it-routes)
- [Ports taken](#ports-taken)
- [Tunnels](#tunnels)
- [Upgrading](#upgrading)
- [Removing it](#removing-it)
- [Compared to alternatives](#compared-to-alternatives)

## Starting it

```sh
tools/local-ingress/ensure          # start it if it isn't running; upgrade it if this checkout's version is newer
tools/local-ingress/ensure status   # the running version, and the checkout that started it
tools/local-ingress/ensure --force  # rebuild and replace it at this checkout's version
```

`ensure` is POSIX `sh` and needs only `docker` with Compose. It runs on the host or in a container using the host's Docker. Whichever checkout starts it first runs it, for every repo. Running `ensure` again does nothing, unless this checkout has a newer version. Its container is `local-ingress`, and it restarts with Docker (`restart: unless-stopped`).

## Trusting the CA

Open [http://ingress.localhost](http://ingress.localhost). It is the one host served over plain HTTP, so it loads before anything is trusted. It has the root certificate to download and the steps for each OS and browser. **Firefox keeps its own store**, so it needs its own step (below). In short:

```sh
curl -fsSo local-ingress-root.crt http://ingress.localhost/root.crt

# macOS: every prompt wants your login password (sudo's, then macOS's own dialog)
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain local-ingress-root.crt
# macOS, for your user only: no sudo, one prompt
security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db local-ingress-root.crt
# Debian, Ubuntu (Chrome on Linux keeps its own store: import it under Settings → Manage certificates → Authorities)
sudo cp local-ingress-root.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates
# Windows, as administrator
certutil -addstore -f ROOT local-ingress-root.crt
```

Firefox uses its own store: import the certificate under Settings → Certificates → Authorities, or set `security.enterprise_roots.enabled` to `true` in `about:config` to trust the system's. An exception left by clicking through a warning earlier stays until you delete it (Certificates → Servers).

**Trusting this root lets it vouch for any site, not only `*.localhost`.** Anyone who has its private key can impersonate your bank to this machine's browsers, as with [mkcert's](https://github.com/FiloSottile/mkcert#readme) root. The key is in the `local-ingress-data` volume, unencrypted, so anything that can use Docker on this machine can read it: a user in the `docker` group, or a container with the Docker socket. The ingress has that socket itself, to read labels, and its `:ro` only keeps the socket file from being replaced: every call of Docker's API still works through it, so a compromised ingress could control Docker. Trust it on a development machine of your own, never share the volume or its key, and [untrust it](#removing-it) when you stop using the ingress.

Trust is per machine, once. The root lasts 10 years and survives every upgrade. Only [removing it](#removing-it) with its volume creates a new one.

## Joining from a container

Attach the container to the `local-ingress` network and label it with [caddy-docker-proxy's labels](https://github.com/lucaslorentz/caddy-docker-proxy#labels-to-caddyfile-conversion). In compose:

```yaml
services:
  app:
    networks:
      - default
      - local-ingress
    labels:
      caddy: ${WORKTREE_NAME}.${REPO_NAME}.localhost
      # The container's own address on the network, so same-named services in other projects never collide
      caddy.reverse_proxy: '{{upstreams 5173}}'
      caddy.tls: internal

networks:
  local-ingress:
    external: true
```

- Only the container serving the app joins. Its sidecars stay off the network, so names like `postgres` keep resolving to the project's own copies.
- The network is external and `ensure` creates it, so run `ensure` (or `docker network create local-ingress`) before `docker compose up`.
- `caddy` may list several hosts, separated by spaces, e.g. a [tunnel's](#tunnels) host as well.
- Name hosts `<worktree>.<repo>.localhost`, and further services `<service>.<worktree>.<repo>.localhost`. Each DNS label is at most 63 characters.
- Keep cookies host-only. A cookie set with `Domain=.<repo>.localhost` is shared between worktrees.

Labels are read when a container starts, with no ingress restart. A container that stops drops out of the routes.

## How it routes

| Request                                                 | Answer                                                                                                                                                                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://<host>` labeled by a running container         | Proxied to the container, with `X-Forwarded-Host` and `X-Forwarded-Proto`                                                                                                                                                                                |
| `https://<host>.localhost` nothing serves               | The help page, with a 404 saying nothing serves it. A name exists only while a container labeled with it runs. A devcontainer's exists while it's up (and loads while its dev server listens), and a name a script started exists until the script stops |
| `http://ingress.localhost`, `https://ingress.localhost` | The help page and `/root.crt`                                                                                                                                                                                                                            |
| Any other `http://`                                     | A temporary redirect (302) to `https://`. There's no HSTS, since browsers would remember it                                                                                                                                                              |
| A host outside `.localhost`                             | Refused, since no certificate is issued for it                                                                                                                                                                                                           |

The configuration is [`Caddyfile`](Caddyfile), merged with the sites generated from labels. A certificate for a host nothing serves is issued on demand, only for `*.localhost` names.

## Ports taken

It needs ports 443 and 80 on loopback. If something else holds them, `ensure` says so. Choose others when running `ensure`:

```sh
LOCAL_INGRESS_HTTPS_PORT=8443 LOCAL_INGRESS_HTTP_PORT=8080 tools/local-ingress/ensure
```

URLs then carry the port (`https://main.<repo>.localhost:8443`), and redirects keep it. Set both variables in your shell profile, so that `ensure` keeps the ports when a devcontainer runs it.

## Tunnels

The ingress only listens on loopback, so a phone or a colleague reaches a worktree through a tunnel you bring: [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), [ngrok](https://ngrok.com/), or similar. The tunnel's own public certificate is what they see, so they never need the local CA. Anyone with the URL reaches your dev server, so stop the tunnel when you're done.

Every recipe connects to the ingress over HTTPS as the worktree's `.localhost` name (the TLS server name, which picks the certificate), and verifies it against the root you downloaded for [trusting the CA](#trusting-the-ca). Plain HTTP doesn't work, because the ingress would redirect the tunnel's requests to `https://` in a loop.

### Quick: no setup

The tunnel rewrites `Host` to the worktree's name, so the ingress needs nothing. With cloudflared as a container on the ingress's network, no account needed:

```sh
docker run --rm --network local-ingress -v "$PWD/local-ingress-root.crt:/root.crt:ro" cloudflare/cloudflared \
  tunnel --no-autoupdate --url https://local-ingress:443 \
  --origin-server-name feat-x.<repo>.localhost --http-host-header feat-x.<repo>.localhost --origin-ca-pool /root.crt
```

It prints a random `https://<words>.trycloudflare.com`. The catch is that the app sees `Host: feat-x.<repo>.localhost`, so absolute URLs it builds (redirects, OAuth redirect URIs) point at `.localhost`, which the phone can't load. A dev server alone, like Vite's, works.

### The tunnel's own host

For URLs the app gets right, the tunnel keeps its public `Host`, and the worktree serves that host too. The host has to be known in advance, so use a fixed one: ngrok's free static domain, or a [named Cloudflare tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-remote-tunnel/) on your own domain.

1. Add it to the worktree's `.devcontainer/.env`, which `initialize.sh` keeps when it rewrites the file:

   ```sh
   TUNNEL_HOST="feat-x.example.com"
   ```
2. Rebuild or reopen the devcontainer. The `caddy` label becomes `feat-x.<repo>.localhost feat-x.example.com`, and `TUNNEL_HOST` reaches the container, where a dev server must accept the host (Vite's `server.allowedHosts`; see leyman's [local-ingress demo](../../demos/local-ingress)).
3. Start the tunnel with the `.localhost` name for TLS, and without rewriting `Host`:
   - **cloudflared**, a named tunnel: route the public hostname to `https://local-ingress:443` with these [origin settings](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/configure-tunnels/origin-parameters/), and run the tunnel as a container on the `local-ingress` network with the root mounted. In a locally managed tunnel's `config.yml`:

     ```yaml
     ingress:
       - hostname: feat-x.example.com
         service: https://local-ingress:443
         originRequest:
           originServerName: feat-x.<repo>.localhost
           caPool: /root.crt
       - service: http_status:404
     ```

     A tunnel managed in the dashboard has the same settings under the hostname's TLS options (Origin Server Name), but no CA file, so it skips verification instead (No TLS Verify).
   - **ngrok**, on the host, where the OS trust store already has the root (ngrok checks upstream certificates against it, or `SSL_CERT_FILE`):

     ```sh
     ngrok http https://feat-x.<repo>.localhost --url feat-x.ngrok-free.app
     ```

The app then sees `Host: feat-x.example.com` and `X-Forwarded-Proto: https`, as in production.

Without the devcontainer, leyman's [`demos/local-ingress/run`](../../demos/local-ingress/run) takes `TUNNEL_HOST` from the environment instead. Its container is cheap to recreate, so a quick tunnel's random host works there too: start the tunnel without `--http-host-header`, then `TUNNEL_HOST=<words>.trycloudflare.com demos/local-ingress/run`.

Checked with the demo: both cloudflared quick tunnel recipes (page, compiled modules and hot reload through the tunnel, and Vite refusing the tunnel's host until it was in `TUNNEL_HOST`). The named cloudflared tunnel and ngrok follow the same settings, unchecked.

## Upgrading

One ingress serves every worktree, on whatever branch, so its configuration is versioned.

- The image holds the whole configuration. The `Caddyfile` and help page are copied into `local-ingress:<VERSION>`, built from this folder, and nothing is mounted from a checkout, so deleting a worktree doesn't break the running ingress.
- `ensure` only moves forward. A checkout with a newer [`VERSION`](VERSION) replaces the container. One with the same version changes nothing (its build comes from cache, and only uncommitted edits to the ingress's files would replace it), and one with an older version leaves it running, so worktrees on old branches don't downgrade it.
- The CA lives in the `local-ingress-data` volume, which upgrades don't touch.
- Changes are additive, so a newer ingress keeps serving older worktrees' labels and network. A breaking change (network name, label format, ports) gets its own version and migration notes here.

When changing anything in the image or the compose file (base image digest included), bump `VERSION`, then run `tools/local-ingress/check-version --record`. The Nx target `check-version` fails if they changed without a bump. The help page footer shows the running version.

To force this checkout's version, even an older one: `ensure --force`.

## Removing it

```sh
docker compose -p local-ingress down --volumes --rmi all
docker network rm local-ingress
```

`--volumes` deletes the CA. Untrust its root afterwards ("Local Ingress Root" in your trust store). A new ingress creates a new root, which needs trusting again.

## Compared to alternatives

- [nginx-proxy](https://github.com/nginx-proxy/nginx-proxy): routes by a `VIRTUAL_HOST` variable, but certificates need mkcert or a companion container.
- [Traefik](https://traefik.io/): label routing, but no internal CA.
- OrbStack domains (`*.orb.local`): OrbStack only.
- [localias](https://github.com/peterldowns/localias), [puma-dev](https://github.com/puma/puma-dev): installed on the host.
- [mkcert](https://github.com/FiloSottile/mkcert): certificates only, made by hand, with no routing.
