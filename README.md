# V1 OpenCode Web Login Module

A standalone login and security gateway in front of OpenCode. It connects to the OpenCode HTTP API without modifying OpenCode's source files. The systemd installer also enables a separate privileged administration service.

Repository: [hgn389/v1-opencode-web-login-module](https://github.com/hgn389/v1-opencode-web-login-module).
Current package version: **1.1.3**.

Version 1.1.3 preserves input declarations unless their checkboxes change and never inserts output declarations when editing input types. Text can be unchecked for non-text models; select at least one input type. Empty output lists are supported in backups.

Version 1.1.2 adds per-model **Input types** checkboxes: Text, Image, Audio, Video and PDF. Newly added and discovered models select all five by default. Existing models use their saved declarations. These settings declare capabilities; actual processing depends on the upstream model, API and OpenCode adapter. Output declarations and unrelated model settings are preserved. Provider backups retain optional `attachment` and `modalities` fields; older backups without these fields remain supported.

Version 1.1.1 fixes the **Save provider** dialog getting stuck during an OpenCode restart. The dialog tracks the submitted change across a temporary disconnect. If the change fails, the module checks that OpenCode has returned to the previous provider configuration before reporting recovery. The chat model picker also transfers compressed provider catalogs and checks the active configuration before reusing a recent result.

Version 1.1.0 adds managed HTTPS for public IPv4 addresses through the CLI and web administration, including automatic renewal and browser redirection after issuance. General settings groups administration tools into an exclusive accordion. The settings dialog scales to 80% on wide screens and uses narrow margins on tablets and phones.

Version 1.0.1 restarts OpenCode only once when importing multiple providers on v1, then verifies the full batch. Rollback also restarts only once.

Version 1.0.0 is the initial release of V1 OpenCode Web Login Module, targeting stable OpenCode v1 from `1.18.20`. The built-in OpenCode model catalog supports individual and provider-group visibility switches. Built-in providers are not editable or included in custom-provider exports. Catalog availability errors leave custom-provider management available.

## Features

- Login with the existing OpenCode credentials, server-side sessions, logout and session revocation.
- Persistent failed-login counters, image CAPTCHA after five incorrect credentials and IP blocking after ten. Shared IPs share counters; this is not MFA.
- Origin/CSRF checks, trusted-proxy handling, authenticated SSE and terminal WebSocket forwarding.
- Web administration for password rotation, module updates, manual OpenCode update/downgrade and OpenAI-compatible custom providers for OpenCode v1.
- Provider model discovery through `GET /models` and browser-local model visibility preferences. Discovery does not prove permission to invoke a model.
- Bundled translations for 63 languages, including right-to-left layouts. No external translation service is called at runtime.

The settings integration is injected by the gateway on the same origin. It is not an official OpenCode GUI extension and may need adjustment when upstream UI structure changes. Direct administration routes remain available.

## Requirements

- Node.js **24 or newer**, npm and Git.
- OpenCode already installed using an official installation method, with credentials configured and a working service. This fork targets stable OpenCode v1 >= `1.18.20`.
- Linux with systemd and administrator access for the managed installation. Web OpenCode updates require `flock` and `runuser` from `util-linux`.
- For systemd installations, keep Node.js and the OpenCode binary in stable locations outside `/root`, `/home` and temporary directories. The shell and service must use the same OpenCode installation.

Install and configure OpenCode first. The module does not install OpenCode or create a separate login account. Keep its backend bound to loopback and do not expose its port publicly.

```sh
node --version
npm --version
command -v opencode
sudo systemctl status opencode.service
```

Paths, service names, accounts and ports vary by machine and instance. The examples below assume `/usr/local/bin/opencode`, `opencode.service`, gateway port `4096` and backend port `4097`; replace them with the actual values.

## Install From Source

After the repository is available, clone the source and inspect the revision before installation. A branch may contain unreleased changes; use a reviewed tag or commit when deploying.

```sh
git clone https://github.com/hgn389/v1-opencode-web-login-module.git /opt/opencode-web-login-src
cd /opt/opencode-web-login-src
npm ci --omit=dev --ignore-scripts
node bin/opencode-web-login.mjs --help
sudo node bin/opencode-web-login.mjs install \
  --opencode-bin /usr/local/bin/opencode \
  --opencode-service opencode.service \
  --host 127.0.0.1 --port 4096 --backend-port 4097 \
  --dry-run
```

Use appropriate ownership or administrator access when creating directories under `/opt`. Inspect the dry-run result, then repeat the installation command without `--dry-run` to apply it. For HTTPS, include the public origin and trusted proxy options described below in both commands.

The installer prepares locked dependencies, creates a dedicated unprivileged gateway account, moves the backend to loopback, installs the gateway and privileged administration services, and checks authentication. It preserves session/IP-block data on reinstall and uses private Git backups to restore changed files and service state if installation fails. Backups can contain credentials and must remain private.

Default managed paths are examples, not universal locations:

| Purpose | Default Example |
| --- | --- |
| Runtime code | `/opt/opencode-login` |
| Gateway environment | `/etc/opencode-login.env` |
| Session and IP state | `/var/lib/opencode-login/security.sqlite` |
| Administration configuration | `/etc/opencode-login-admin.json` |
| Administration state | `/var/lib/opencode-login-admin/` |
| Administration socket | `/run/opencode-login-admin/control.sock` |
| Backend password environment | `/etc/opencode-login-backend-password.env` |
| Installation backups | `/var/lib/opencode-login-install-backup/` |

Custom `--name` and `--install-dir` values change these paths. Check `install --help` and the installed units rather than assuming the defaults.

```sh
sudo systemctl status opencode.service opencode-login.service opencode-login-admin.service
sudo node /opt/opencode-login/bin/opencode-web-login.mjs doctor --config /etc/opencode-login.env
```

`doctor` checks configuration and the backend authentication response; it does not test a password or guarantee compatibility with every future OpenCode release. The installer prints a login URL using the configured port. Open `/login` and use your OpenCode credentials; `/logout` revokes the current session.

For direct LAN access, bind `--host` to the server's LAN IP and restrict the firewall. **HTTP is unencrypted: credentials and session traffic can be intercepted. Use it only on a trusted network or inside a secure tunnel. Use HTTPS for Internet access.** Binding all interfaces does not configure a firewall. Restart the gateway if interface IPs change.

## Nginx And HTTPS

For a DNS name or an existing certificate, configure nginx and your certificate separately. The module can also issue and renew a Let's Encrypt certificate directly for a public IPv4 address.

For a same-host reverse proxy, include these options when installing or reinstalling:

```sh
--public-origins https://coding.example.com --trusted-proxies 127.0.0.1,::1
```

Equivalent gateway settings are `LOGIN_PUBLIC_ORIGINS=https://coding.example.com` and `LOGIN_TRUSTED_PROXIES=127.0.0.1,::1`. Rerun the installer with all existing options when changing host, ports, origins or proxy trust so administration retains the correct installation parameters.

Example nginx configuration after obtaining a valid certificate (replace domain and certificate paths):

```nginx
# Place map in the nginx http context.
map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}
server {
    listen 80;
    server_name coding.example.com;
    location / { return 301 https://coding.example.com$request_uri; }
}
server {
    listen 443 ssl;
    server_name coding.example.com;
    ssl_certificate /etc/letsencrypt/live/coding.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/coding.example.com/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:4096;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

This example overwrites client-supplied forwarding headers at the first trusted proxy. For multiple proxies, explicitly validate the forwarding chain and trust only controlled IPs/CIDRs. Test with `sudo nginx -t` before reloading nginx. Check external client IP handling, login, SSE and WebSockets before exposing the service.

### Managed HTTPS For A Public IPv4 Address

Install **Certbot 5.4 or newer** and start `nginx.service` with `/etc/nginx/conf.d/*.conf` enabled. The CLI and web administration look for Certbot in `/snap/bin`, `/opt/certbot/bin` and `/usr/bin`, in that order. Use `--certbot /absolute/path/to/certbot` for another installation. Assign the public IPv4 address to the server, allow inbound TCP on port 80 and the configured gateway port (4096 by default), and use an IP and ports available for a dedicated nginx site. Port 80 must stay reachable for HTTP-01 renewal.

In the web interface, open **General settings → SSL**, select a public IPv4 address and confirm the subscriber agreement to start issuance. The panel shows certificate expiry and the HTTPS login URL. For CLI use, run the following after installing the managed gateway. Replace `YOUR_PUBLIC_IPV4` with the address shown on the server. Use `--name` if the gateway was installed under a custom service name.

```sh
sudo node bin/opencode-web-login.mjs tls issue --ip YOUR_PUBLIC_IPV4 --dry-run
sudo node bin/opencode-web-login.mjs tls issue --ip YOUR_PUBLIC_IPV4 --agree-tos
```

Use `--agree-tos` only after accepting the [Let's Encrypt subscriber agreement](https://letsencrypt.org/repository/). Issued certificates appear in public [Certificate Transparency logs](https://letsencrypt.org/docs/ct-logs/). Add `--email ADDRESS` to provide an account contact.

The command configures nginx to serve the ACME challenge, requests a short-lived IP certificate, and moves the gateway to loopback. Use `https://YOUR_PUBLIC_IPV4:4096/login` after setup, substituting the configured gateway port if it differs. HTTP on port 80 and on the gateway port redirects to that HTTPS address. The ACME challenge still uses port 80. Rerunning the command migrates a managed IP installation that served HTTPS on port 443 to the configured gateway port. Changing the origin requires users to sign in again.

The systemd timer checks every hour and Certbot reloads nginx after renewal. For the default installation name and Certbot path, verify the schedule and test renewal with:

```sh
systemctl list-timers opencode-login-ip-renew.timer
sudo /snap/bin/certbot renew --cert-name opencode-login-ip --dry-run
```

The command is intended for a single managed gateway on the IP. For an existing custom origin, proxy configuration, or IPv6 setup, use the matching nginx and certificate configuration for that deployment.

## Web Administration

After logging in, use the Web Login Module settings entries or these exact gateway paths:

| Route | Purpose |
| --- | --- |
| `/web-login/password` | Rotate the OpenCode password; all sessions are revoked |
| `/web-login/updates` | Module update checks, channel and automatic-update preferences |
| `/web-login/opencode` | Manual OpenCode update or downgrade |
| `/web-login/providers` | OpenCode v1 custom providers and model visibility |
| `/web-login/blacklist` | Review blocked sign-in addresses and unblock selected entries |
| `/web-login/transfer` | Import/export provider JSON and download a sample |

Administration requires the managed systemd installation, an active session accepted by OpenCode, origin/CSRF validation and confirmation for disruptive changes. It does not ask for the current password again. Save work before restarting or updating services. Passwords must be 16 to 128 characters. Standalone/library use does not gain privileged administration automatically.

Module automatic updates are **off by default** and the default channel is stable. When enabled, checks run hourly. The beta channel permits prereleases; stable excludes them. Only newer versions are accepted from published GitHub Releases of `hgn389/v1-opencode-web-login-module`, never from a branch snapshot. The updater requires the exact versioned asset path, an uploaded asset with a GitHub API `sha256:` digest, matching size and digest, an allowlisted archive and matching package/shrinkwrap identities. It then invokes the installer with backup/rollback. A digest protects integrity relative to trusted GitHub metadata, not against a compromised maintainer account.

OpenCode updates remain separate and manual. They use the official npm package `opencode-ai`, SHA-512 verification from `registry.npmjs.org` and version discovery from `anomalyco/opencode`. They do not use this module's fork as an OpenCode source. Web updates require a supported root-managed global npm installation. Other official installation methods may need their own terminal upgrade flow. Downgrading can affect database compatibility; keep backups.

Custom provider discovery sends a Bearer key only to the configured endpoint, does not follow redirects, and limits response size/time and request rate. Private-network discovery and unencrypted HTTP require separate confirmations. Keys are not filled back into the browser. Changing the endpoint requires replacing or clearing the key. Visibility preferences are browser/origin-local and do not delete configured models.

The provider editor supports deleting selected models and switching visibility for selected models in bulk. The visibility list also has a switch for each provider and uses page scrolling rather than a nested scrolling area.

General settings groups IP Blacklist, Import / Export JSON, Update Web Login Module and Update & Downgrade into an accordion at `/web-login/general`. Exports omit API keys unless explicitly included; JSON containing keys is a plaintext secret and must be kept private. Imports add new provider IDs without overwriting existing ones. Download the sample JSON for the expected structure, then replace its example provider and model values before importing.

## Security And Operations

- Sessions expire after eight hours maximum or 30 minutes without authenticated activity. Logout revokes them server-side. SSE/WebSocket sessions are rechecked periodically.
- Failed-credential counters and IP blocks survive restarts. CAPTCHA is single-use with a five-minute lifetime; CAPTCHA/session failures do not count as wrong credentials.
- HTTPS origins use Secure, HttpOnly, SameSite=Strict `__Host-` cookies. Proxy trust must be correct for client IP enforcement.
- Keep environment files, administration configuration, SQLite/WAL/SHM files, encryption keys, provider secrets, logs and private backups out of Git and release assets. State directories require private ownership/permissions; do not weaken symlink or permission checks to bypass errors.
- The root administration service is a privileged security boundary. Keep its socket private and never expose it through nginx. Do not expose the OpenCode backend to bypass the gateway.
- If credentials were ever published, revoke/rotate them first. Removing a current file does not remove Git history or existing release assets.

Run maintenance commands as the state-owning account and use your actual instance paths:

```sh
sudo -u opencode-login node /opt/opencode-login/bin/opencode-web-login.mjs blocked --config /etc/opencode-login.env
sudo -u opencode-login node /opt/opencode-login/bin/opencode-web-login.mjs unblock 192.0.2.10 --config /etc/opencode-login.env
sudo -u opencode-login node /opt/opencode-login/bin/opencode-web-login.mjs revoke-sessions --config /etc/opencode-login.env
journalctl -u opencode-login.service --since today
```

## Standalone And Library Use

Start a credential-protected OpenCode backend on loopback, copy `environment.example` to a private environment file, configure it and run:

```sh
node bin/opencode-web-login.mjs serve --config /absolute/path/login.env
```

For library use, install this local package and import `createLoginServer` from `v1-opencode-web-login-module`. Importing does not open a port or create a database. Call `listen()` to start and `close()` to stop; configuration helpers are exported from `v1-opencode-web-login-module/config`. Choose a private absolute state path and distinct gateway/backend endpoints.

## Upgrade And Release Packaging

Migration from another fork requires a **manual installation**: its updater targets a different repository and rejects the new identity. Do not disable its safety checks. Use a reviewed source revision or a verified new release package, then rerun `install` with all the previous host, port, service, origin, proxy and path options. Updating a clone or global CLI alone does not update the running service.

Releases use an npm-format `.tgz` plus a `.tgz.sha256` sidecar as GitHub Release attachments. GitHub's automatic source archives are not compatible updater assets. `release:pack` is a local packaging command and does not publish anything.

```sh
npm ci --ignore-scripts
npm test
npm run release:pack -- /absolute/path/release-output
git diff --check
```

The packaging command runs `npm pack --ignore-scripts`, validates the entire archive through the real updater (including exact runtime manifest, package identity and dependency locks), then writes:

```text
v1-opencode-web-login-module-1.1.3.tgz
v1-opencode-web-login-module-1.1.3.tgz.sha256
```

Only files in the updater allowlist may appear. Tests, packaging scripts, repository metadata and operational state are excluded. The README, font and existing license notices remain included. Dependencies are fetched from npm at installation, not bundled from local `node_modules`.

Publication is a separate, explicitly authorized step: create a matching version tag/release, mark beta versions as prereleases, attach the validated archive and checksum, and verify GitHub reports the exact asset URL, size and `sha256:` digest matching the local checksum. A sidecar alone cannot satisfy the web updater. No commit, push, tag, npm publication or GitHub Release is performed by the packaging command.

After an authorized release exists, users can download both attachments from the repository's release page and verify before installation:

```sh
sha256sum --check v1-opencode-web-login-module-1.1.3.tgz.sha256
sudo npm install -g --ignore-scripts ./v1-opencode-web-login-module-1.1.3.tgz
opencode-web-login --help
```

The command name remains `opencode-web-login`. Replacing an older global package may require removing its conflicting global CLI first; do not use forced overwrites or remove service data. Run `opencode-web-login install` with the existing installation options to update the service after updating the CLI.

## Attribution And License

Derived from [hgn389/opencode-web-login-module](https://github.com/hgn389/opencode-web-login-module). OpenCode is a separate upstream project maintained at [anomalyco/opencode](https://github.com/anomalyco/opencode). This repository is distributed under the MIT license provided by its owner; see `LICENSE`. Third-party components retain their own licenses. The bundled DejaVu font notice is preserved at `assets/LICENSE-fonts.txt`.
