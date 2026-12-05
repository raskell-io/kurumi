# Troubleshooting

## The app

| Problem | What to do |
|---------|------------|
| Stuck on an old version | Wait for the *Reload* prompt, or Settings → Offline & storage → **Reset offline copy** (notes stay) |
| "This vault was saved by a newer Kurumi" | Another device synced with a newer version. Reload to update this one |
| Slow start with many notes | Settings → Offline & storage → *Startup* shows the load time. [Optimize the vault](offline.md#optimize-a-big-vault) |
| Notes gone after clearing site data | Browser storage was wiped. Restore from sync (set it up again and sync) or from a JSON backup. Ask the browser to *Keep data* in Settings → Offline & storage |
| Notes gone on a phone, in a privacy browser | Some browsers erase every site's data on purpose: DuckDuckGo's fire button, private or incognito windows when closed, "clear on exit" settings. Safari may also remove the data of a site you haven't opened for a week unless Kurumi is on the Home Screen. Install Kurumi (Add to Home Screen) and set up [sync](sync.md), so a copy exists elsewhere |
| After the first sync between two devices, one device's notes were gone and only the other's (or the example notes) showed | A fault in versions up to 0.9.0 when two devices that were each used on their own synced for the first time. The notes are still in the document. Update Kurumi (the *Reload* prompt; the version is under Settings → About) and open it: it brings them back and says how many. Don't reset or clear anything first |
| After a sync Kurumi showed a different vault | Up to 0.9.0 a device followed whichever vault another device had open. Your notes are in their own vault: pick it in the vault menu at the top of the sidebar. From 0.9.1 each device stays where it is |
| A file says it hasn't synced to this device yet | Sync the device that added it, then this one |
| Sharing into Kurumi / opening `.md` files does nothing | Only in the installed app on Chrome/Edge (sharing: Android). See [what each platform supports](offline.md#what-each-platform-supports) |

## Reporting a problem

Settings → About → **Report a problem** (or `Cmd/Ctrl+K` → *Report a
problem*) collects what is needed to help: Kurumi's version, your
browser, how sync is set up and its last error, and recent error
messages. No notes, titles, passwords or addresses of your storage. Add
a few words on what happened, in any language, then copy it into a
message or open an issue with it. Nothing is sent by Kurumi itself.

## Sync

Start with **Settings → Sync → Check sync**. It tries each part of the
sync in turn (is the device online, does the storage answer and accept
this device, can notes be saved there, can this device read the synced
copy, does a full sync go through) and says which step fails and why.
The one thing it writes is a few bytes under a fixed name in your
storage, to prove that saving works.

Sync errors are said in plain words, such as "The storage you sync with
refused this device". *Check sync* shows the technical message beside
them, which is the part to quote when you report a problem.

| Problem | What to do |
|---------|------------|
| "This address is a web page, not a sync server" | The server address needs to end in `/sync`. Kurumi completes an address typed without it; if you still see this, the address points somewhere else |
| "The server does not accept this device's key" | The device was removed from *Devices that sync*, or the token was mistyped. Connect it again with *Add a device* on another device, or see [No device left that syncs](sync-server.md#no-device-left-that-syncs) |
| Sync button says *Offline* | It syncs as soon as the device is back online |
| "The synced copy is encrypted. Enter its passphrase" | Settings → Sync → End-to-end encryption → enter the passphrase |
| "The passphrase doesn't open the synced copy" | Check for typos; the passphrase may have been changed on another device |
| A note from the phone takes a while to show on the laptop | It's sent when you put the phone app away, and the open laptop looks every 20 seconds. If the phone suspended the app first, it's sent the next time you open Kurumi there. See [When sync runs](sync.md#when-sync-runs) |
| Self-hosted server: the page says to open the setup link | Connecting needs the link the server printed when it started (`docker compose logs kurumi`, or the terminal). A restart prints a new one |
| Self-hosted server: "This address is not https" | Browsers don't let Kurumi sync with plain http on another machine. Put the server behind https: [server/README.md](../server/README.md#it-has-to-be-https) |
| Self-hosted server: the pairing link shows the wrong address | Set `PUBLIC_URL` to the https address your devices use, and restart |
| The camera doesn't start under *Connect to another device* | Allow the camera for Kurumi in the browser's site settings, or paste the link from *Add a device* instead |
| Git: authentication failed | The token expired or lacks write access to the repo |
| Git: a conflict dialog | The same note changed on both sides; pick a side or combine them |
| Local folder: permission prompt every time | Browsers ask again after a restart; click *Allow*. Installed apps keep the permission longer |
| Two devices show different notes | Sync both, one after the other. Check that both use the same method and server (Settings → Sync) |
| Linked folder: "Folder not found" | The folder moved or its disk isn't connected. Edit the vault (the pencil in the vault menu): *Locate…* if it moved, or reconnect the disk and *Rescan* |
| Linked folder: changes made elsewhere don't show | The vault's dialog says whether the folder is being watched. On a network share changes take a few seconds; if watching stopped, *Rescan* |
| Linked folder: "Saving this note is paused" | The file changed elsewhere on the lines you edited. *Resolve…* shows both; nothing is written until you choose |
| Linked folder: a picture doesn't show | It must be a path inside the folder (relative to the note, or starting with `/` from the top) and at most 25 MB |

More on the server: [sync server troubleshooting](sync-server.md#troubleshooting).
More on the git agent: [agent/README.md](../agent/README.md).

## AI

| Problem | What to do |
|---------|------------|
| The speech model seems stuck while loading | Settings → Local AI shows how far it is: one percentage over all its files, with the megabytes. *Setting the model up…* after the download can take a minute or two the first time. If it says *Nothing has arrived for a while*, press *Start again*: what had arrived is kept. If that doesn't help, clear the model cache there and download again |
| Ask Kurumi asks for setup | Add an API key (Settings → AI assistant) or turn on a local text model (Settings → Local AI) |
| Transcribing offline fails | The Whisper model hasn't been downloaded on this device yet: Settings → Local AI → *Download all* while online |

## Still stuck

Open an issue on [GitHub](https://github.com/raskell-io/kurumi/issues)
or [Codeberg](https://codeberg.org/raskell-io/kurumi/issues) with the
version from Settings → Offline & storage and what you did.
