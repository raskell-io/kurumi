# Your own sync server

The Kurumi sync server is a small Cloudflare Worker that stores your sync
copy and files in an R2 bucket, both on **your** Cloudflare account. The
free plan covers personal use, and you don't need a command line.

```
Phone ─┐                      your Cloudflare account
Laptop ┼── HTTPS + token ──▶  Worker (kurumi-sync)  ──▶  R2 bucket
Tablet ┘                       GET/PUT /sync              kurumi-doc.automerge
                                                          kurumi-blobs/…
```

Rather not use Cloudflare? The same server runs on your own machine:
[Self-hosting](self-hosting.md).

## Set it up

1. **Deploy.** Click the button (also in Kurumi: Settings → Sync →
   Use Kurumi on another device → *Set up on Cloudflare*):

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/raskell-io/kurumi/tree/main/worker)

   Sign in or create a free Cloudflare account, keep the suggested
   names, and let Cloudflare create the Worker and the bucket.

2. **Connect.** Open the Worker's address shown at the end (like
   `https://kurumi-sync.<you>.workers.dev`) and click **Connect Kurumi**.
   Kurumi opens and this device starts syncing.

   Do this right after deploying: the first person to connect owns the
   server, and the button disappears after that.

3. **Add your other devices.** On a device that already syncs: Settings →
   Sync → **Add a device**. On the new device, open Kurumi, choose
   **Connect to another device** and scan the code. The new device sets
   itself up and syncs. Details, and what to do without a camera:
   [Add your phone or another computer](sync.md#add-your-phone-or-another-computer).

The *Add a device* code and link work like a key to the server. Keep them
to yourself. If you've turned on [encryption](encryption.md), the new
device also needs the passphrase, which is never part of them.

## Remove a device

Each device you add gets a key of its own. Settings → Sync → **Devices
that sync** lists them; the bin removes one, a lost phone for instance.
It can no longer sync, and your other devices are untouched. Notes
already on that device stay on it: if they matter, turn on
[encryption](encryption.md) too, so a copy it fetched later can't be read.

Devices connected before Kurumi 0.11 share one key and appear as one
entry, *Devices connected earlier*, which can only be removed as a whole;
connect them again with *Add a device*. The last device that can sync
can't be removed. A server deployed before 0.11 has no such list until
it is updated (redeploy it from the same button; your data stays).

## Keep a way back in

The keys to your server are on your devices and nowhere else. With one
device only, losing or resetting it leaves your notes on the server and
nothing that can reach them. Settings → Sync says so under **A way back
in**, and offers the remedy:

- **Make a recovery link** and keep it in a password manager. It is a
  key of its own, listed with your devices as *Recovery link*; remove it
  there if it ever leaks, and make a new one. It is shown once.
- A second device that syncs (your phone) does the same job: it can add
  the next one with *Add a device*.

With [encryption](encryption.md) on, a new device also needs your
passphrase. It is in no link, and nothing can replace it.

## No device left that syncs

A reset laptop, a lost phone. Your notes are still on the server. Try
these in order:

1. **A device that still syncs.** A phone, another browser: *Add a
   device* there adds the new one.
2. **Your recovery link.** In Kurumi on the new device: **Connect to
   another device** (welcome screen, Settings → Sync, or ⌘K) and paste it.
3. **Neither?** You own the server, so you give it a new key:
   - In the [Cloudflare dashboard](https://dash.cloudflare.com) open
     **Workers & Pages**, then your sync server (`kurumi-sync` unless you
     named it otherwise) → **Settings** → **Variables and Secrets** →
     **Add**. Type *Secret*, name exactly `SYNC_TOKEN` (capitals, an
     underscore, no space), and as its value a long random password you
     make up. Press **Deploy**: until then the server doesn't know it.
   - Open your server's address in the browser
     (`https://kurumi-sync.<you>.workers.dev`), open *No device left
     that syncs?*, enter that password and press **Connect Kurumi**.
     Kurumi opens, connected, and your notes come back.
   - Add your other devices from this one, and make a recovery link.

The server's page has that field from Kurumi 0.14.2 on. On an older
server (the page only says it is connected), either redeploy it from the
same button (your data stays), or enter the key in Kurumi instead:
Settings → Sync → Kurumi server → *Enter a server address and token by
hand*, with your server's address and the password. **Test connection**
says whether the server takes it.

Keep that `SYNC_TOKEN` password in a password manager too: it lets you
back in any time. To withdraw it, delete the secret and deploy.

Running the [self-hosted server](self-hosting.md) instead? Set
`SYNC_TOKEN` in its environment and restart it; the rest is the same.

## Already set up the old way?

Servers deployed with a `SYNC_TOKEN` secret keep working. In Kurumi:
Settings → Sync → Kurumi server → *Enter a server address and token by
hand*: the address ending in `/sync` and the token. *Add a device* works
from there too. The command-line setup is described in
[worker/README.md](../worker/README.md).

## Cost

Cloudflare's free plan includes 100,000 Worker requests a day and 10 GB
of R2 storage with 1 million writes and 10 million reads a month. A sync
is a handful of requests, so personal use stays far below that.

## What the server can see

Without encryption, whoever controls the Cloudflare account (you, and
Cloudflare itself) could read the stored copy. With
[end-to-end encryption](encryption.md) the bucket only holds ciphertext.
The token is stored as a SHA-256 hash, in a place the sync API can't
reach.

## Troubleshooting

| Problem | What to do |
|---------|------------|
| *Connect Kurumi* says the server is already connected | Someone (probably you) connected already. Use *Add a device* on a device that syncs. If none does, redeploy a new server |
| "Forbidden" / "Unauthorized" | The token on this device doesn't match. Re-add the device with a fresh code |
| Paired on an iPhone, but the Home Screen app is empty | The Home Screen app keeps its own data. Open it and use *Connect to another device* there |
| Sync errors right after deploy | Wait a minute for the Worker and bucket to be ready, then press sync |
| Changes don't show on the other device | Check that both say *Synced*; sync runs when the app is open, see [When sync runs](sync.md#when-sync-runs) |
| "The synced copy is encrypted" | Enter the passphrase in Settings → Sync, see [Encryption](encryption.md) |

Live logs: `cd worker && npx wrangler tail` (or `mise run tail`).
