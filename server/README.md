# The Notes, Finally: the server

`npm start` runs it at http://localhost:8443, for this computer only. Nothing below is needed for that.

## No sign-in: what that means

Everyone who can reach the server can read, change and delete every note. So:

- It only answers the computer it runs on, unless you set `HOST`.
- Never put it on the internet. For access from outside your home or office, use a VPN, or a reverse proxy that
  asks for a password.
- It refuses requests that come from other websites.
- **Password protect…** on a section still encrypts its pages, whoever opens the app.

## Settings

All optional. Put them in `server/.env`, one `NAME=value` per line:

- `HOST`: `0.0.0.0` answers other devices on your network. Default `127.0.0.1` (this computer only).
- `PORT`: default `8443`.
- `ALLOWED_HOSTS`: other names you open the server by, comma separated. IP addresses, `localhost` and the
  computer's own name always work.
- `DATA_DIR`: where the notes are, default `server/data`.
- `TLS_CERT`, `TLS_KEY`: PEM files, default `server/certs/server.crt` and `server.key` when they exist.
- `PUSH_SUBJECT`: a contact for the browser push services, for example `mailto:you@example.com`. Apple may refuse
  the default.

## Use it from your phone and other computers

### 1. Open it to your network

Put `HOST=0.0.0.0` in `server/.env`. On Windows, also let it through the firewall, in an administrator PowerShell:

```
New-NetFirewallRule -DisplayName "The Notes, Finally" -Direction Inbound -Protocol TCP -LocalPort 8443 -Profile Private -Action Allow
```

### 2. Make an HTTPS certificate

Phones only install the app, and keep it working offline, over HTTPS. Make a certificate for every name and
address you will use to reach the server:

```
npm run server:cert -- <server-hostname> <server-IP> [more names or IPs]
e.g.  npm run server:cert -- notes-host notes-host.corp.local 10.20.30.40
```

This writes `server\certs\`:
- `ca.crt`: the one file each device must trust (step 3).
- `ca.key`: keep it private. Only needed to make a new server certificate later, for example when the
  server's IP changes. Re-running the command reuses it, so devices don't need to trust a new file.
- `server.crt` and `server.key`: used by the server. They are valid for 397 days, so re-run the command
  before they expire.

If your company already has an internal certificate authority, you can use a certificate from it instead:
set `TLS_CERT` and `TLS_KEY` in `server\.env` to its PEM files and skip step 3.

### 3. Trust the certificate on each device

Copy `server\certs\ca.crt` to the device, for example by email to yourself.

- **Windows PC**: double-click `ca.crt` → Install Certificate → Current User → *Place all certificates in
  the following store* → **Trusted Root Certification Authorities**. Then restart the browser.
- **Android**: Settings → Security → More security settings → Encryption & credentials → Install a
  certificate → **CA certificate** → pick `ca.crt`. The menu path varies by phone, so you can also search
  Settings for "CA certificate".
- **iPhone / iPad**: open `ca.crt` (from Mail or Files) → Settings shows *Profile Downloaded* → Install.
  Then go to Settings → General → About → **Certificate Trust Settings** and turn on full trust for
  "Notes Private CA".

### 4. Install the app

Open `https://<server>:8443` on the device, then:

- Edge or Chrome on a computer: the **Install app** icon in the address bar.
- Android Chrome: menu → **Add to Home screen** / **Install app**.
- iPhone Safari: Share → **Add to Home Screen**.

Every page is downloaded in the background, so the app also works away from the server and catches up when it is
back in reach.

## Start it automatically (Windows)

In an administrator PowerShell, with your own path and account:

```
$a = New-ScheduledTaskAction -Execute "C:\path\to\the-notes-finally\server\start.cmd"
$t = New-ScheduledTaskTrigger -AtStartup
$s = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit 0
Register-ScheduledTask -TaskName "The Notes, Finally" -Action $a -Trigger $t -Settings $s -User "COMPUTER\account" -Password "<password>" -RunLevel Limited
Start-ScheduledTask -TaskName "The Notes, Finally"
```

The log is `server\data\server.log`.

## Your data

- Everything is in `server/data/finally.db` (SQLite). A copy is made every day in `server/data/backups/`, and the
  last 14 are kept.
- To restore a backup: stop the server, delete `finally.db`, `finally.db-wal` and `finally.db-shm`, copy the
  backup to `finally.db`, and start it. Devices merge their own copies back in when they connect.
- The database was called `somewhere.db` before the app was renamed. The server renames it, and its backups, the first
  time it starts.
- To move the server: stop it and copy `server/data/`, `server/certs/` and `server/.env`.
- **Export** in the app (bottom of the notebook list) also saves a full copy, from any device.
- Page history keeps every version from the last 2 days, one an hour for 2 weeks, then one a day up to 90 days.

**Reminders.** The server sends due-date reminders through the browser maker's push service (Google, Microsoft,
Mozilla or Apple), so it needs to reach the internet for them. Their text is encrypted for the device. Keep
`server/data/push-keys.json`: with a new key pair, every device has to turn reminders off and on again.

**From a version with accounts.** Put its `notes.db`, or one of its daily backups renamed to `notes.db`, in
`server/data/` before the first start, and its notes are brought in. If it holds the notes of several users, set
`IMPORT_USER` to one of them. Page history is not in those files. Attachments aren't either, but each device sends
the ones it has the next time it opens the app. **Export** from the old version first, to be safe.
