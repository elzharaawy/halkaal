# Installer test on a second Windows PC (test data only)

Two PCs on the same Wi-Fi. **PC 1** is the development PC, at `10.7.226.142` (if PC 1 reconnects to the Wi-Fi this
address can change: run `ipconfig` on PC 1 and use its "Wi-Fi" IPv4 address instead). **PC 2** is the test PC. Everything
uses the seeded demo data: nothing is deployed and no real customer data is involved.

Test logins:

| What                | Login                                               |
| ------------------- | --------------------------------------------------- |
| HQ (owner)          | `owner@harbour.test` / `tably-dev-password`         |
| Terminal, Camden    | Marco Rossi, PIN `1234` (manager Ana Costa, `4321`) |
| Relay test location | Rita Relay, PIN `2580` (you create her in step B9)  |

## A. On PC 1: let only PC 2 in

1. PC 2 is `10.7.233.208`. Windows has this Wi-Fi ("KIIT-WIFI-NET", adapter "Wi-Fi 6") set as **Private**, so the rule
   is for the Private profile; the Wi-Fi setting is not changed. (If PC 2's address changes, run `ipconfig` on PC 2 and
   use its "Wi-Fi" IPv4 address in step 3.)
2. On PC 1, right-click **Start** > **Terminal (Admin)** (or **Windows PowerShell (Admin)**) > **Yes**.
3. Paste this and press Enter:

   ```powershell
   # Turn off the old "allow Node.js from anywhere" rules (Private and Public). They are only disabled, not deleted.
   Get-NetFirewallRule -Direction Inbound |
     Where-Object { $_.DisplayName -in 'Node.js JavaScript Runtime', 'node.exe' } |
     Disable-NetFirewallRule
   # Allow only PC 2, only over this Wi-Fi (Private profile), only the three test ports.
   New-NetFirewallRule -DisplayName 'Tably LAN test' -Group 'Tably LAN test' -Direction Inbound -Action Allow `
     -Protocol TCP -LocalPort 4000,5273,5275 -RemoteAddress 10.7.233.208 `
     -Profile Private -InterfaceAlias 'Wi-Fi 6' -Program 'C:\Program Files\nodejs\node.exe'
   ```

   You should see one rule printed, with `DisplayName : Tably LAN test` and `Enabled : True`.

4. If Windows later asks "Allow Node.js JavaScript Runtime to communicate on these networks?", click **Cancel**.

## B. On PC 2: HQ and the terminal on PC 1

5. Open Edge or Chrome and go to `http://10.7.226.142:5273/login`. You should see the Tably sign-in page.
6. Type the email `owner@harbour.test` and the password `tably-dev-password`, then click **Sign in**. You should see HQ,
   with **Camden High St** in the **Location** box at the top left.
7. Open a new tab and go to `http://10.7.226.142:5275/terminal/`. You should see "Camden Terminal 1", a green
   **Online** pill and **Who is signing in?**
8. Click **Marco Rossi**, type `1` `2` `3` `4` on the keypad. You should see the floor plan (Bar, Dining room, ...) and
   "Marco R." at the top right. Then:
   - click **+ Takeaway** > **Start order**: you should see "Takeaway" with an **Open** pill;
   - click **Desserts** > **Tiramisu**: the line appears on the left, Total **$10.89** ($10.00 + tax);
   - click **Send to kitchen**: the line shows as sent;
   - click the back arrow (top left): the takeaway is listed under **My tables**.
9. Back in the HQ tab, add a location and a person for the Relay (so Camden keeps working without the Relay):
   - go to `http://10.7.226.142:5273/locations`, click **Add location**, type the Name `Relay test`, leave the rest,
     click **Add location**. You should see "Relay test" in the list;
   - in the **Location** box at the top left, choose **Relay test**;
   - go to `http://10.7.226.142:5273/staff`, click **Add staff**, type the Name `Rita Relay`, choose Role **Manager**,
     check that Location says **Relay test**, type the Terminal PIN `2580`, click **Add staff**. You should see Rita
     Relay in the list.

## C. On PC 2: install the Relay

10. Copy `TablyRelaySetup-0.1.1.exe` from PC 1 to PC 2's **Downloads** folder (USB stick or a shared folder). On PC 1
    it is at `C:\Users\KIIT\Desktop\halkaal\apps\relay\release\TablyRelaySetup-0.1.1.exe` (about 37 MB). If PC 2
    still has the failed 0.1.0 install, just run 0.1.1 over it: it unlocks and keeps the existing settings.
11. Double-click it. It is not signed, so Windows shows "Windows protected your PC": click **More info** >
    **Run anyway**. Then click **Yes** in the administrator prompt.
12. In "Tably Relay 0.1.1 setup", **Tably cloud API address** already says `http://10.7.226.142:4000` (over the failed
    install the box is greyed and the button says **Upgrade**). Click **Install** (or **Upgrade**). The box below
    fills with steps, among them "Writing the Relay settings to C:\ProgramData\Tably\Relay\.env" (or "Keeping the
    Relay settings ...") and "NT SERVICE\TablyRelay can read C:\ProgramData\Tably\Relay\.env", and ends with "The
    Relay is running as the TablyRelay service" and "Console on this PC: http://127.0.0.1:4101/console/". Click
    **Close**. If it says the Relay does not answer, the message now ends with the last lines of `relay.log`: send them
    to Claude.
13. On PC 2, open `http://127.0.0.1:4101/console/`. You should see **Pair this Relay** and **Enter this code in Tably
    HQ** with a 6-character code (letters and digits, no 0, O, 1 or I). It is valid for 10 minutes.
14. In the HQ tab, go to `http://10.7.226.142:5273/devices/relay`:
    - **Location**: choose **Relay test**, click **Next**;
    - click **The Relay shows a code**;
    - type the 6 characters from step 13, leave Name as `Relay`, click **Pair Relay**.
      You should see "Relay is paired with Relay test".
15. Back in the console (step 13 tab): within a few seconds it asks a manager to sign in. Click **Rita Relay** and type
    `2580`. You should see **Overview** with **Cloud connection** online.
    Expected on this test setup: PC 1 has no certificate authority, so the Relay cannot get its HTTPS certificate and
    the Relay log (`C:\ProgramData\Tably\Relay\logs\relay.log`, open it as administrator) notes
    `CERTIFICATES_UNAVAILABLE` on every check. Pairing and syncing still work; tablets on the Relay
    need part D.
16. In HQ, with **Relay test** in the **Location** box, the Relay card in the sidebar should say **Synced** (or
    **Pending sync** for a few seconds).
17. On PC 2, open **Services** (Start, type `services`): **Tably Relay** is **Running**, Startup type **Automatic**.

## D. Optional: a terminal on the Relay (plain HTTP, test only)

18. On PC 2, open Notepad **as administrator** (Start, type `notepad`, right-click > **Run as administrator**), then
    **File** > **Open** `C:\ProgramData\Tably\Relay\.env` (choose **All files** at the bottom right).
19. Change the line `NODE_ENV=production` to `NODE_ENV=development` and save. This turns HTTPS off. Never do this at a
    real venue.
20. In **Services**, right-click **Tably Relay** > **Restart**.
21. Open `http://127.0.0.1:4100/console/` (the console moves to port 4100 without HTTPS), sign in as **Rita Relay** /
    `2580`, click **Terminals**. Under **Add a tablet**, type the Name `Test tablet`, Role **POS**, click the button
    below. You should see a 6-digit code and an address ending in `/terminal/?pair=` plus the code.
22. Open that address on PC 2, replacing the start of it with `http://127.0.0.1:4100`. You should see the terminal
    with "Relay test" at the top. Click **Rita Relay**, type `2580`, click **+ Takeaway** > **Start order** >
    **Desserts** > **Tiramisu** > **Send to kitchen**.
23. In the console's **Overview**, the order's events show **Pending sync**, then **Synced**.

## E. Clean up

24. In HQ, go to `http://10.7.226.142:5273/devices`, find **Relay** (Relay test), click **Revoke** > **OK**. You should
    see a **Revoked** pill.
25. On PC 2: **Settings** > **Apps** > **Installed apps** > **Tably Relay** > **...** > **Uninstall**. Click **OK**, and
    **Yes** when it asks to remove the Relay's data. You should see "The Tably Relay is removed."
26. On PC 1, in the administrator PowerShell, remove the test rule:

    ```powershell
    Remove-NetFirewallRule -Group 'Tably LAN test'
    ```

    The old Node.js rules stay disabled. To turn them back on (not recommended: they allow every network):

    ```powershell
    Get-NetFirewallRule -Direction Inbound |
      Where-Object { $_.DisplayName -in 'Node.js JavaScript Runtime', 'node.exe' } |
      Enable-NetFirewallRule
    ```

27. Tell Claude when you are done, so it stops the network copies of HQ (port 5273) and the terminal (port 5275).
