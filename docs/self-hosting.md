# Self-hosting

Kurumi has no service of its own to depend on: the app is a set of static
files, and sync goes to storage you choose. This page is for running all
of it on your own hardware.

## The sync server on your own machine

The easiest way to sync is the [Kurumi server](sync-server.md). Besides
Cloudflare, it runs on any computer you own: a home server, a NAS, a
Raspberry Pi, a VPS.

1. **Start it.** With a domain name pointing at the machine and Docker
   installed:

   ```bash
   git clone https://github.com/raskell-io/kurumi && cd kurumi/server
   KURUMI_DOMAIN=sync.example.org docker compose up -d
   docker compose logs kurumi
   ```

   No domain, no Docker, or a proxy of your own: see
   [server/README.md](../server/README.md) for Tailscale, Cloudflare Tunnel
   and plain Node.

2. **Connect.** The log shows a setup link. Open it in the browser you use
   Kurumi in and click **Connect Kurumi**. That device now syncs.

3. **Add your other devices** from Kurumi: Settings → Sync → **Add a
   device** shows a code; the phone scans it under *Connect to another
   device*. See [Add your phone or another computer](sync.md#add-your-phone-or-another-computer).

From there it behaves exactly like the Cloudflare one, including
[end-to-end encryption](encryption.md).

**It needs an https address.** Browsers don't let Kurumi talk to a plain
`http://` server on another machine. The compose file brings Caddy, which
gets a certificate by itself; the README covers the other ways.

**Your notes are plain files** in one folder (a Docker volume by default):
back it up by copying it. Each device also keeps its own full copy.

## Storage you already run

Kurumi also syncs with servers you may have already, and these can be
paired to a phone with a code just the same:

| You run | Method in Settings → Sync → Other ways to sync | Needs |
|---------|-----------------------------------------------|-------|
| Nextcloud, ownCloud, a Synology | WebDAV | The server must allow requests from Kurumi's address (CORS) |
| MinIO, Garage, another S3-compatible store | S3 storage | CORS on the bucket for GET and PUT |

## The app itself

`npm install && npm run build` writes the app to `build/`: static files
for any web server. Serve them at the root of a (sub)domain, and answer
unknown paths with `404.html`, which starts the app (GitHub Pages and
Cloudflare Pages do that by themselves). It must be served over https:
installing it, the camera and encryption need that.

A self-hosted app is a separate place from kurumi.raskell.io: each address
has its own notes in the browser. To move, connect both to the same sync
server once. If you host both app and server, start the server with
`KURUMI_APP_URL` set to your app's address, so its setup link opens there.

## What isn't self-hostable yet

- **Git sync from the browser** knows GitHub, GitLab and Codeberg only. For
  a Gitea or Forgejo of your own, use a folder on your computer with the
  [sync agent](../agent/README.md), which uses your machine's git. That
  works on computers, not on a phone.
- **AI** beyond the on-device models goes to the providers listed in
  [AI](ai.md). A model server of your own can't be added yet; the on-device
  models need nothing but the browser.
