# Your steps: putting the private test copy online

For the owner. Do these in order. Nothing is online until step 9, and nothing is paid until step 2.

**What you get:** Tably on one DigitalOcean server, with made-up data only. Cloudflare asks everybody for an e-mail code
first, and only the addresses you list get one. Cost: about **$29 a month**, plus about **$10 a year** for a domain if you
don't have one. You can delete it all at any time.

**Time:** about two hours the first time.

**Three rules**

1. Passwords and keys go in your **password manager** only. Never in a chat (not with Claude either), an e-mail or GitHub.
2. Never type a real guest, employee or card into the test copy.
3. If a step does not look like it says here, stop and ask. Menu names at Cloudflare and DigitalOcean change now and then.

Below, replace `example.com` with your own domain everywhere.

---

## Part A: the test copy

### 1. Cloudflare account and domain

1. Make an account at **cloudflare.com**. Switch on two-step sign-in (**My Profile > Authentication**).
2. Get a domain: buy one under **Domain Registration**, or add one you own and follow Cloudflare's instructions until it
   says **Active**.

### 2. DigitalOcean account

1. Make an account at **digitalocean.com** and add your card.
2. Switch on two-step sign-in (**My Account > Security**).
3. Set a billing alert of **$40** (**Billing > Billing alerts**), so a surprise reaches you early.

### 3. A key for the server

The key is a file on your PC that opens the server instead of a password.

1. On your Windows PC open **PowerShell** and type:

   ```powershell
   ssh-keygen -t ed25519
   ```

   Press Enter for the file name. Then choose a password for the key and keep it in your password manager.

2. Show the public half and copy the whole line (it starts with `ssh-ed25519`):

   ```powershell
   type $env:USERPROFILE\.ssh\id_ed25519.pub
   ```

   Only this `.pub` line may be shared. The file without `.pub` never leaves your PC.

### 4. The sign-in page (before anything is online)

At Cloudflare open **Zero Trust** and choose the **Free** plan. It asks for a team name: any short name.

1. **Integrations > Identity providers > Add new identity provider > One-time PIN.** This is the code sent by e-mail.
2. **Access controls > Applications > Create new application > Self-hosted and private.**
   - Name: `Tably test copy`.
   - **Add public hostname** three times: `hq-staging.example.com`, `shop-staging.example.com`, `pos-staging.example.com`.
     Leave the path empty.
   - Session duration: **1 month**.
   - Add a policy. Name `Testers`, action **Allow**, include **Emails**: type each tester's address.
     Do **not** choose "Everyone", and do not add "Login methods" under Include: either would let anybody in.
3. Save it. Open the application again and copy its **AUD tag** (a long code, not a secret) into a note. Also note your
   **team name**.

### 5. A place for the backups

1. At Cloudflare open **R2 Object Storage** and switch it on. It may ask for a card. The test copy uses far less than the
   free 10 GB.
2. **Create bucket**: name `tably-staging-backups`.
3. In the bucket's **Settings**, add an **object lifecycle rule**: delete objects after **14 days**.
4. Back on the R2 page: **Manage API tokens > Create API token**. Permission **Object Read & Write**, only for the bucket
   `tably-staging-backups`.
5. Keep the three values it shows in your password manager: **Access Key ID**, **Secret Access Key** and the **endpoint**
   (`https://….r2.cloudflarestorage.com`). The secret is shown once.

### 6. The server

1. At DigitalOcean: **Create > Droplets**.
   - Region **New York**.
   - Image **Ubuntu 24.04 (LTS)**.
   - Size **Basic, Regular, 4 GB / 2 vCPU / 80 GB** ($24 a month).
   - Backups **on, weekly** ($4.80 a month).
   - Authentication **SSH key > New SSH key**: paste the line from step 3.
   - Name `tably-staging`.
2. Copy the server's IP address. In PowerShell (use your own address):

   ```powershell
   ssh root@203.0.113.10
   ```

   Type `yes` the first time, then your key's password. You are now on the server.

3. Get Tably and prepare the server (about five minutes). Copy one line at a time:

   ```bash
   git clone --branch phase-1 https://github.com/elzharaawy/halkaal.git /opt/tably
   bash /opt/tably/infra/staging/prepare-server.sh
   cd /opt/tably/infra/staging
   ```

   It must end with `The server is ready.` The server now accepts only your key, and nothing from the web.

### 7. The settings

1. On the server:

   ```bash
   ./tably settings
   ```

   It asks for your domain and makes every password by itself. Then it shows the **backup key** once. Copy both lines into
   your password manager, then type `saved`. **Without this key no backup can ever be opened.**

2. Add the values from step 5, one at a time. Each command asks for the value, and what you paste stays hidden:

   ```bash
   ./tably set R2_BUCKET
   ./tably set R2_ENDPOINT
   ./tably set R2_ACCESS_KEY_ID
   ./tably set R2_SECRET_ACCESS_KEY
   ```

   The bucket is `tably-staging-backups`.

### 8. The tunnel

The tunnel connects your server to Cloudflare from the inside, so the server opens no door.

1. At Cloudflare: **Networking > Tunnels > Create a tunnel**. Name `tably-staging`.
2. It shows an install command with a very long code after `--token` (it starts with `ey`). **Don't run the command.**
   Copy only the code, and on the server:

   ```bash
   ./tably set TUNNEL_TOKEN
   ```

3. In the tunnel, open **Routes > Add route > Published application** and make these three:

   | Address                    | Service           |
   | -------------------------- | ----------------- |
   | `hq-staging.example.com`   | `http://web:8080` |
   | `shop-staging.example.com` | `http://web:8080` |
   | `pos-staging.example.com`  | `http://web:8080` |

   For each one open the extra settings, switch on **Protect with Access**, and fill in your team name and the AUD tag from
   step 4. This is the second lock: a request without a Cloudflare sign-in is refused at your server too.

### 9. Start it

1. Tell Claude: **"deploy the test copy"**. It has GitHub prepare the programs, which takes about ten minutes. Nothing is
   merged.
2. Open your GitHub profile > **Packages > tably-staging > Package settings > Change visibility > Public**, so the server can
   download them. They hold only the code that is already public, and no password.
3. On the server:

   ```bash
   ./tably setup
   ```

   If you would rather skip GitHub, leave out 1 and 2 and use `./tably setup --build`: the server then makes the programs
   itself, which is slower.

4. It ends with `Everything works`. Before that it must say **"A stranger is stopped at the sign-in page on all three
   addresses."** If it says **NOT PRIVATE**, type `./tably stop` at once and check step 4.

### 10. Look at it yourself

1. Open a **private browser window** and go to `https://hq-staging.example.com`. You must see **Cloudflare's** page asking
   for an e-mail, not Tably.
2. Type an address that is **not** on your list. No code may arrive.
3. Type your own. The code arrives by e-mail, and then you see Tably's own sign-in.
4. Show the demo logins on the server, and copy them into your password manager:

   ```bash
   ./tably logins
   ```

### 11. Prove a backup

```bash
./tably restore-test
```

Paste the backup key when it asks. It must end with **"The backup restores."** It compares every row and every picture with
the original, and leaves the test copy alone.

From now on a backup is made every night by itself, at about 4 in the morning in New York.

### 12. Tablets and phones

1. On the tablet open Chrome or Safari and go to `https://pos-staging.example.com`.
2. Sign in with an e-mail address on your list. This is once per tablet and lasts a month.
3. Tap **Open the till**. It asks for a pairing code: make one in HQ under **Devices**.
4. To put it on the home screen, use the browser's menu: **Install** or **Add to Home Screen**.
5. Do the same with **Open the kitchen screen** on another tablet.

**When a tablet says "Cannot reach the server":** its month is over. Open `https://pos-staging.example.com` in the browser and
sign in again. Reloading the till is not enough.

---

## Part B: testing a venue PC (Relay). Optional, later

Skip this until you want to test working without internet. A Relay is a program and cannot type an e-mail code, so it needs
a **key of its own** for Cloudflare. That key opens only the two addresses a Relay uses. Nothing is opened for anybody
without it.

**Decide first:** this adds a second way through the front door, for whoever holds the key. Do it only if you agree to that,
and remove it after the test (B6).

**You also need Relay 0.1.7 or newer.** Ask Claude for the installer: 0.1.6 cannot use the key.

**B1. The key.** Cloudflare **Zero Trust > Access controls > Service credentials > Service tokens > Create**. Name
`Tably Relay`, duration 1 year. Keep the **Client ID** and **Client Secret** in your password manager (the secret is shown
once).

**B2. What the key opens.** **Access controls > Applications > Create new application > Self-hosted and private.**

- Name `Tably Relay`.
- Two public hostnames, both `pos-staging.example.com`: one with path `api/v1/relay`, one with path `api/v1/health`.
- One policy: action **Service Auth** (not "Bypass" and not "Allow"), include **Service Token: Tably Relay**.
- Copy this application's **AUD tag**. In the tunnel's `pos-staging` route, add it under **Protect with Access** next to the
  first one.

**B3. Certificates for the tablets.** On the server:

```bash
./tably set RELAY_DOMAIN
./tably relay-ca
./tably start
```

For the first, type `venue-staging.example.com`.

**B4. The venue PC.** Run the Relay setup. As the cloud address give `https://pos-staging.example.com`. Then open Notepad **as
administrator**, open `C:\ProgramData\Tably\Relay\.env`, add these two lines with your own values, and save:

```
RELAY_ACCESS_CLIENT_ID=...
RELAY_ACCESS_CLIENT_SECRET=...
```

Restart **Tably Relay** in **Services**. Its console shows a code: enter it in HQ under **Devices > Relay**.

**B5. The tablets.** They talk to the venue PC over your own Wi-Fi and never see Cloudflare. They need two things from
[venue-network.md](venue-network.md) and [tablet-certificates.md](tablet-certificates.md): the PC's name in your router, and
the certificate file `tably-relay-ca.pem` that B3 made on the server.

**B6. When the test is over.** Revoke the Relay in HQ, then delete the service token and the `Tably Relay` application at
Cloudflare.

---

## Later

| You want to                 | On the server, in `/opt/tably/infra/staging`                    |
| --------------------------- | --------------------------------------------------------------- |
| See if everything is fine   | `./tably check`                                                 |
| See the demo logins         | `./tably logins`                                                |
| Start again with fresh data | `./tably wipe`                                                  |
| Go back to last night       | `./tably restore`                                               |
| Get the newest Tably        | tell Claude, then `git pull`, then `./tably update`             |
| Switch it off for a while   | `./tably stop` (the server still costs money)                   |
| Let someone in or out       | Cloudflare: the application `Tably test copy`, policy `Testers` |

**To end it for good:** delete the Droplet and its backups at DigitalOcean, then the tunnel, the Access applications and the
R2 bucket at Cloudflare.

More detail, and what to do when something fails: [runbooks/staging.md](runbooks/staging.md).

Where the Cloudflare steps come from (read 2026-12-25):
[applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) ·
[e-mail codes](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) ·
[tunnels](https://developers.cloudflare.com/tunnel/get-started/) ·
[service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) ·
[paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) ·
[R2 keys](https://developers.cloudflare.com/r2/api/tokens/). The server:
[DigitalOcean](https://docs.digitalocean.com/products/droplets/getting-started/recommended-droplet-setup/).
