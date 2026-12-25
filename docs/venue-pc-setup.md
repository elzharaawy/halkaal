# Venue PC setup checklist (Relay)

For the person who sets up the Windows PC that runs the Tably Relay at a venue. Do every step before the venue
trades on the Relay. Work through it in order and tick each box.

**Why this matters.** The Relay keeps a copy of the location's HQ data on the PC's disk so staff can sign in when
the internet is down. That copy includes the staff PIN hashes and the tablets' device-token hashes. It also holds
the day's orders and payments until they upload, and the Relay's own keys. Anyone who can read the disk or use the
PC's Windows account can try to get at all of that. Disk encryption protects a PC that is stolen or thrown away. A
Windows account that only the venue manager uses protects it while the PC is in the back office.

You need:

- an administrator account on the PC;
- the venue owner's Microsoft account, or another safe place for the recovery key (see step 1.3);
- access to the venue's router settings.

## 1. Disk encryption

Windows 11 has two forms. **Device encryption** comes with Windows 11 Home on supported hardware. **BitLocker**
needs Windows 11 Pro. Either is enough. Encrypt the whole system drive, plus any other drive the Relay's data
folder sits on.

- [ ] **1.1 Check what the PC supports.** Open **Settings > Privacy & security**.
  - If you see **Device encryption**, the PC supports it. Go to 1.2a.
  - If not, open **Control Panel > System and Security > BitLocker Drive Encryption**. That needs Windows 11 Pro.
    Go to 1.2b.
  - If neither is there, the PC can't be used as a Relay as it is. Upgrade it to Windows 11 Pro, or use other
    hardware.
- [ ] **1.2a Device encryption (Home).** Sign in to the administrator account with the owner's Microsoft account,
      then turn **Device encryption** on. Windows saves the recovery key to that Microsoft account.
- [ ] **1.2b BitLocker (Pro).**
  - Choose **Turn on BitLocker** for the system drive (C:).
  - Choose **Encrypt entire drive**.
  - Choose **New encryption mode**.
  - Run the BitLocker system check, then restart.
- [ ] **1.3 Store the recovery key away from the PC.** Keep it in the owner's Microsoft account
      (account.microsoft.com/devices/recoverykey), or print it and keep it off the premises. Never keep it on the PC,
      a USB stick left with it, or a note in the office.
- [ ] **1.4 Check it worked.** In an administrator terminal, run `manage-bde -status C:` and look for
      **Protection On** and **Percentage Encrypted: 100%**. On Home, **Settings > Privacy & security > Device
      encryption** shows it as on.
- [ ] **1.5 Check other drives.** Repeat for any other drive that holds the Relay's data folder (`RELAY_DB_PATH`).

## 2. Windows accounts

Use two accounts:

- one **standard** (non-administrator) account that only the venue manager uses, for the console and daily work;
- one **administrator** account for setup and updates, whose password the owner keeps.

The Relay itself runs as a Windows service under its own built-in account (`NT SERVICE\TablyRelay`), not as either
person, and its data folder can be read only by that service, SYSTEM and administrators.

- [ ] **2.1 Create the venue manager account.** Go to **Settings > Accounts > Other users > Add account** and make
      it a **Standard user**. Give it a strong password. A Windows Hello PIN is fine as well, but not as the only way
      in for a shared login.
- [ ] **2.2 Keep the administrator account separate.** Its password is not the venue manager's. Don't use it for
      daily work.
- [ ] **2.3 Remove other ways in.**
  - Delete or disable any other accounts (old staff, a shared "Office" login, the vendor's setup user).
  - The Guest account must stay off.
  - Turn off automatic sign-in (`netplwiz`: **Users must enter a user name and password** stays ticked).
- [ ] **2.4 Lock when unattended.**
  - Go to **Settings > Accounts > Sign-in options** and set **If you've been away, when should Windows require you
    to sign in again?** to **Every time**.
  - Go to **Settings > Personalization > Lock screen > Screen timeout** and set the screen to turn off after
    5 minutes or less.
  - The Relay is a service: it keeps running while the screen is locked and when nobody is signed in.
- [ ] **2.5 Keep the PC awake.** Go to **Settings > System > Power** and set the PC never to sleep when plugged
      in. Locking the screen and signing out are fine; sleep stops the Relay.
- [ ] **2.6 Install the Relay service** from the administrator account.
  - Copy the setup Tably provides (`TablyRelaySetup-<version>.exe`) to the PC and run it. It asks for administrator
    rights and the Tably cloud API address. It brings its own Node.js; nothing else needs installing first.
    (Silent, for managed PCs: `TablyRelaySetup.exe /quiet /api-url <Tably cloud API address> /log setup.log`.)
  - Only for the private test copy: add `RELAY_ACCESS_CLIENT_ID` and `RELAY_ACCESS_CLIENT_SECRET` to `.env`
    (`docs/staging-steps.md` part B). A real venue needs neither.
  - It installs the **Tably Relay** service, which starts on boot and restarts within 5 to 60 seconds if it stops. It
    puts the programs in `C:\Program Files\Tably\Relay` and the data (SQLite file, settings in `.env`, logs) in
    `C:\ProgramData\Tably\Relay`, which only the service, SYSTEM and administrators can open.
  - Check: **Services** (`services.msc`) shows **Tably Relay** as Running, Automatic, and the console opens at
    `http://127.0.0.1:4101/console/` on this PC.
  - Restart the PC once and check it comes back without anyone signing in (the console's uptime starts again).
  - Updates install themselves: the Relay downloads a new version signed by Tably and installs it when the cash
    drawer is closed and every change has reached the cloud (usually after closing). If the new version does not
    start properly it goes back to the previous one on its own. Leave the PC on and connected overnight.
  - To upgrade by hand, run a newer setup (it keeps the data and settings). To remove, use **Settings > Apps >
    Installed apps > Tably Relay > Uninstall** (it asks whether to delete the data too, and refuses while changes are
    still waiting to upload), or `"C:\Program Files\Tably\Relay\uninstall.exe" /quiet [/remove-data]`.
- [ ] **2.7 Don't back up the data folder (`C:\ProgramData\Tably\Relay`) elsewhere.** The cloud already has everything once it syncs. A copy on
      a USB drive or network share takes the PIN hashes out of the encrypted disk.

## 3. Other settings the Relay depends on

- [ ] **3.1 Clock.** Turn on **Settings > Time & language > Date & time > Set time automatically**.
  - The console warns when the clock is more than 2 minutes out.
  - Past 5 minutes the Relay can no longer sync.
- [ ] **3.2 Network profile.** Set the venue network to **Private** (**Settings > Network & internet**, then the
      network's properties).
- [ ] **3.3 Firewall.** The setup adds the rule **Tably Relay (tablets)**: TCP 4100, **Private networks only**.
      Check it in **Windows Defender Firewall > Advanced settings > Inbound Rules**, and that no other rule opens
      Node.js on Public networks. The console port (4101) listens on this PC only.
- [ ] **3.4 Fixed address.** In the router, reserve the PC's LAN address (a DHCP reservation), so the tablets'
      address for the Relay doesn't change.
- [ ] **3.5 Name lookup without internet.** Tablets reach the Relay at the hostname shown in the console's sidebar
      footer (`https://192-168-…-….r….<domain>:4100`). Make the venue network answer it, also offline: a local DNS
      entry on the router, or one of the fallbacks in [venue-network.md](venue-network.md). If none fits, tell Tably
      before the pilot.
- [ ] **3.6 Tablets trust the certificate.** While the Relay certificate comes from the Tably CA, every tablet
      needs the Tably CA installed: steps for iPad, Android and Windows, with or without an MDM, are in
      [tablet-certificates.md](tablet-certificates.md). Open the Relay's address on each tablet once and check it
      loads with no certificate warning.
- [ ] **3.7 Windows Update.** Leave updates on, and set **active hours** to cover trading hours so the PC doesn't
      restart during service.

## 4. If the PC is lost, stolen or replaced

- [ ] In Tably HQ, **Devices > Relay**: revoke or replace this Relay.
  - Its credential stops working at once.
  - If the PC ever comes online again, it deletes its HQ copy and its keys.
- [ ] Ask staff to choose new PINs in HQ. The old PIN hashes were on that disk, and encryption protects them only
      while the PC is off or locked.
- [ ] Before a replaced PC is reused or thrown away, reset it with **Remove everything** and **Clean the drive**.

## Sign-off

| Check                                                                        | Done by | Date |
| ---------------------------------------------------------------------------- | ------- | ---- |
| `manage-bde -status C:` shows Protection On, 100 % (or Device encryption on) |         |      |
| Recovery key stored away from the PC                                         |         |      |
| Venue manager account is a standard user, the only one used daily            |         |      |
| Screen locks after 5 minutes or less; the PC never sleeps                    |         |      |
| Tably Relay service Running, Automatic; back by itself after a restart       |         |      |
| `C:\ProgramData\Tably\Relay` not synced or copied anywhere                   |         |      |
| Automatic time on, network Private, firewall Private only                    |         |      |
| DHCP reservation and local DNS entry for the Relay hostname                  |         |      |
| Every tablet opens the Relay over HTTPS with no warning                      |         |      |
