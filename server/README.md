# Kurumi sync server, on your own machine

The same sync server Kurumi offers on Cloudflare ([worker/](../worker/)),
running on a computer you own: a home server, a NAS, a Raspberry Pi, a
VPS. It keeps your sync copy and attachments as plain files in one folder.
Nothing else is involved: no account, no database, no dependencies.

```
Phone ─┐                      your machine
Laptop ┼── HTTPS + token ──▶  kurumi-server  ──▶  a folder
Tablet ┘                                          kurumi-doc.automerge
                                                  kurumi-blobs/…
```

One server holds one person's notes. For someone else, run a second one.

## The short version

With a domain name pointing at the machine and Docker installed:

```bash
git clone https://github.com/raskell-io/kurumi && cd kurumi/server
KURUMI_DOMAIN=sync.example.org docker compose up -d
docker compose logs kurumi
```

The log shows a setup link. Open it in the browser you use Kurumi in and
click **Connect Kurumi**: that device now syncs. Your other devices join
from Kurumi itself, by scanning a code (Settings → Sync → **Add a
device**).

## It has to be https

Kurumi runs on an https page, and browsers don't let such a page talk to
a plain `http://` server (your own computer, `localhost`, is the one
exception). So the server needs an https address your devices can reach.
Three ways, pick the one that fits:

| You have | Do this |
|----------|---------|
| A domain name and open ports 80/443 | `docker compose up -d` as above: Caddy gets and renews the certificate by itself |
| [Tailscale](https://tailscale.com) on your devices | Run the server (below), then `tailscale serve --bg 8787`. Use the `https://<machine>.<tailnet>.ts.net` address it prints as `PUBLIC_URL`. Only your own devices can reach it |
| A Cloudflare account, no open ports | Run the server, then a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) to `http://localhost:8787`. Use the tunnel's hostname as `PUBLIC_URL` |
| An existing reverse proxy (nginx, Traefik, a NAS's own) | Proxy your https host to port 8787 and pass `X-Forwarded-Proto` and `X-Forwarded-Host`, or set `PUBLIC_URL` |

The setup page tells you if it was opened over plain http from another
machine, and won't offer to connect: that could never sync.

## Running it

**Docker, without the bundled Caddy** (behind your own proxy, Tailscale or a tunnel):

```bash
docker run -d --name kurumi-server --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v kurumi-data:/data \
  -e PUBLIC_URL=https://sync.example.org ghcr.io/raskell-io/kurumi-server
docker logs kurumi-server                                    # the setup link
```

The image is published with each Kurumi release from 0.9.0 on, for x86 and
ARM (Raspberry Pi, most NAS). Before that, or to run your own changes,
build it from the repository root and use `kurumi-server` as the image name:

```bash
docker build -f server/Dockerfile -t kurumi-server .
```

**Without Docker** (Node.js 22.18 or newer, nothing to install):

```bash
PUBLIC_URL=https://sync.example.org DATA_DIR=/srv/kurumi node server/kurumi-server.mjs
```

It needs the `server/` and `worker/` folders of this repository side by side.

## Settings

All optional, as environment variables:

| Variable | Default | What it's for |
|----------|---------|---------------|
| `PUBLIC_URL` | what the proxy reports | The https address devices use. Set it when the setup link shows the wrong address |
| `DATA_DIR` | `./kurumi-data` (`/data` in the image) | Where the files go |
| `PORT` | `8787` | |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | The interface to listen on. Keep it local when a proxy on the same machine is in front |
| `KURUMI_APP_URL` | `https://kurumi.raskell.io` | Where Kurumi itself runs, if you host the app too. The setup link opens it there |
| `SYNC_TOKEN` | none | A token you choose, instead of the setup link. Then in Kurumi: Settings → Sync → *Enter a server address and token by hand* (address ending in `/sync`) |
| `MAX_UPLOAD_MB` | `512` | Largest single upload (the sync copy, or one attachment) |

## Good to know

- **The setup link** works until a device has connected, and a restart
  makes a new one. Without it nobody can claim the server, so it's safe to
  have the server online before you've connected.
- **Backups:** copy the data folder (or the `kurumi-data` volume). Files
  are written whole or not at all, so a copy taken at any moment is
  usable. Every device also keeps its own full copy of your notes.
- **Encryption:** turn on *End-to-end encryption* in Kurumi's Sync settings
  and the folder only ever holds ciphertext.
- **Lost every device, or want to start over?** Stop the server, delete
  `kurumi-config/tokens.json` in the data folder, start it again: it shows
  a new setup link. Devices paired before no longer get in.
- **Updating:** `git pull`, then `docker compose up -d --build`; with the
  published image, `docker pull ghcr.io/raskell-io/kurumi-server` and start
  the container again; with Node, restart the process. The data folder is
  untouched.
- **A bind-mounted folder** instead of the named volume
  (`-v /srv/kurumi:/data`) must be writable by user 1000, or run the
  container with `--user "$(id -u):$(id -g)"`.
- **What the server sees:** the token (stored only as a hash), and your
  notes as one opaque file, readable by whoever controls the machine unless
  you turn on encryption. It logs errors, nothing else.

## How it relates to the Cloudflare one

It is the same code (`worker/src/index.ts`); this folder only adds the
HTTP listener and the folder storage. Kurumi can't tell them apart, and
you can move between them: connect a device to the new server, and its
notes are uploaded there.

Tests: `npx vitest run server` (from the repository root).
