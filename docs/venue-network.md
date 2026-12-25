# Venue network: how tablets find the Relay

For whoever sets up a venue's network: the person installing the Relay PC, or the venue's IT contact. It
explains one thing: making the Relay's name work on the venue Wi-Fi, also when the internet is down.

## What tablets need

Tablets reach the Relay over HTTPS at a name like

```
https://192-168-1-20.r0190a1b2c3d47e5f8a9b0c1d2e3f4a5b.venue.tably.app:4100/terminal/
```

- The first label is the Relay PC's LAN address with dashes.
- The second label is the Relay's id.
- The last part is the domain set by Tably.

The Relay's certificate only covers names in this form, so the tablets must use the name, not the bare address.
The exact name is in the Relay console's sidebar footer, and it is in the QR codes on the Terminals page.

Every tablet has to turn that name into the PC's address. Today **nothing on the internet answers it yet**: the
public DNS for the domain is part of the public-CA work in [tablet-certificates.md](tablet-certificates.md). Until
then, the venue network must answer it.

Two things apply whichever option below you use:

1. **Reserve the PC's address** in the router (a DHCP reservation). The name contains the address, so if the
   address changes, the name changes. The console then shows the new name, and the DNS entry and the tablets need
   the new one.
2. **Tablets must use the router for DNS.**
   - On Android, set **Settings > Network & internet > Private DNS** to **Off** or **Automatic**, not a named
     provider.
   - On any tablet, don't set a fixed DNS server such as 8.8.8.8 in the Wi-Fi settings.
   - Device-management profiles that force encrypted DNS also skip the router.

## Option 1 (use this): a local DNS entry on the router

Add a host entry on the router that maps the Relay's name to the PC's reserved address. The router answers it from
its own table, so it keeps working with the internet down. Routers call this something like "Local DNS", "DNS host
mapping", "Static DNS" or "Host overrides". For example:

| Router              | Where                                                        |
| ------------------- | ------------------------------------------------------------ |
| pfSense             | Services > DNS Resolver > Host Overrides                     |
| OPNsense            | Services > Unbound DNS > Overrides                           |
| MikroTik (RouterOS) | `/ip dns static add name=<relay name> address=<PC address>`  |
| OpenWrt             | Network > DHCP and DNS > Hostnames                           |
| Others              | Search the router's manual for "local DNS" or "host mapping" |

Then check from a tablet on the venue Wi-Fi:

1. Open the Relay's address from the console footer. It loads with no certificate warning (see
   [tablet-certificates.md](tablet-certificates.md)).
2. Unplug the router's internet cable and reload. It still loads.

If the router has **DNS rebinding protection** (OpenWrt, pfSense, FRITZ!Box and others), a local entry is not
affected by it. It matters later, when the public DNS starts answering these names: add the Tably domain to the
protection's exceptions then.

## If the router can't hold a local DNS entry

Many internet-provider routers can't. In order of preference:

1. **Add a router that can.** Put a small router or access point that supports local DNS in front of the venue
   Wi-Fi (one running OpenWrt, for example), or ask the internet provider for a router that does. This is the
   only fallback that needs no change in Tably and no setting on each tablet.
2. **Give the tablets a DNS server that knows the name.** Many routers that can't hold host entries can still
   choose the DNS server handed out by DHCP. Point it at a device on the LAN that answers the Relay's name and
   forwards everything else, such as a Pi-hole or another small DNS server. The Relay PC could do this job itself
   later; that needs a small DNS responder in the Relay, which isn't built yet.
3. **The Relay announcing itself on the LAN (mDNS / Bonjour).** The Relay would also answer a `.local` name, such
   as `tably-relay-1a2b.local`, with no router or DNS server involved.
   - iPads resolve `.local` names out of the box. On Android, support depends on the version: test it on the
     venue's tablets.
   - A public CA can't issue certificates for `.local` names, so this only works with the Tably CA, which means
     managed tablets ([tablet-certificates.md](tablet-certificates.md)).
   - It needs two code changes, neither built yet: the Relay announcing its name, and the cloud adding the
     `.local` name to the Relay's certificate.
4. **A hosts entry on each device.** This works only where the operating system has a hosts file that the
   device-management tool can write. That means Windows tablets and laptops (`C:\Windows\System32\drivers\etc\hosts`,
   pushed by Intune or Group Policy). **iPads and Android tablets have no hosts file** that management tools can
   set, so this isn't an option for them.

If none of these fits a venue, tell Tably before the pilot: the tablets would only reach the Relay while the
internet is up.

## Printers

Kitchen and receipt printers are network ESC/POS printers on the same LAN as the Relay (port 9100). Give each one a
fixed address on the router (a DHCP reservation, as for the Relay PC), then add it by that address on the Relay
console's Printing page and press Test print. The Relay talks to printers directly, so they need no internet and no
DNS entry. Keep printers off any guest Wi-Fi: anyone who can reach port 9100 can print on them.
