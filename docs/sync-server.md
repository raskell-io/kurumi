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

## No device left that syncs

A reset laptop, a lost phone: if no device can show *Add a device* any
more, nothing in Kurumi can let you back in, by design. The key was only
ever on your devices; the server keeps a fingerprint of it and can't show
it. Your notes are still on the server, and you own the server, so you
give it a new key in your Cloudflare account:

1. Check first that really no device is left: a phone that still syncs
   can add the laptop with *Add a device*.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com) open
   **Workers & Pages**, then your sync server (`kurumi-sync` unless you
   named it otherwise) → **Settings** → **Variables and Secrets** → **Add**.
   Type *Secret*, name `SYNC_TOKEN`, and as its value a long random
   password you make up (a password manager's generator is ideal). Deploy.
3. In Kurumi: Settings → Sync → Kurumi server → *Enter a server address
   and token by hand*. The address is your server's, ending in `/sync`
   (`https://kurumi-sync.<you>.workers.dev/sync`); the token is the
   password from step 2. Sync: your notes come back.
4. Add your other devices from this one with *Add a device*.

If you had [encryption](encryption.md) on, the device also asks for your
passphrase. That one can't be replaced: without it the copy on the server
can't be read.

Running the [self-hosted server](self-hosting.md) instead? Set
`SYNC_TOKEN` in its environment and restart it; steps 3 and 4 are the same.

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
