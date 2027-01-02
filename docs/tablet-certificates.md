# Tablets and the Relay certificate

Two parts:

- **Part 1** is for whoever manages a venue's tablets (an MDM admin, or the person setting up the venue). It covers
  how to make tablets trust the Relay today.
- **Part 2** is for the Tably team. It is the plan for tablets nobody manages.

## Background

The Relay serves the terminal and kitchen screen over HTTPS with a certificate for its own name
(`*.r<relay id>.<domain>`, see [venue-network.md](venue-network.md)). The Tably cloud issues that certificate from
the **Tably CA**, its own certificate authority (`RELAY_CA_CERT` on the API). The Relay renews its certificate by
itself every couple of months. Tablets never need to act on that, as long as they trust the Tably CA.

A tablet trusts the Tably CA only if it is installed on it. Until then the browser shows a certificate warning, and
the terminal can't install as an app or work offline.

## Part 1: installing the Tably CA on managed tablets

### Get the CA certificate

Tably gives you `tably-relay-ca.cer`. That file is the public certificate only, with no key, so it is safe to
send around. On the Tably side it comes from the API's `RELAY_CA_CERT`:

```bash
# RELAY_CA_CERT holds the PEM with "\n" for line breaks; write it out as a file:
node -e "require('fs').writeFileSync('tably-relay-ca.pem', process.env.RELAY_CA_CERT.replaceAll('\\\\n', '\\n'))"
openssl x509 -in tably-relay-ca.pem -outform der -out tably-relay-ca.cer   # DER, what most MDMs expect
openssl x509 -in tably-relay-ca.pem -noout -subject -fingerprint -sha256   # check: "Tably Relay CA"
```

Send the SHA-256 fingerprint along with the file, by a different route (a phone call, or the onboarding ticket),
so the venue can check they got the right one.

### iPad (iPadOS)

- **With an MDM** (Jamf, Intune, Kandji, Mosyle, Apple Business Essentials, ...):
  1. Create a configuration profile with a **Certificate** payload containing `tably-relay-ca.cer`.
  2. Assign it to the venue's iPads.
  3. Certificates installed by an MDM are trusted for websites automatically; there is nothing to switch on.
- **Without an MDM** (a single test iPad):
  1. AirDrop or email the `.cer` to the iPad and open it.
  2. Go to **Settings > General > VPN & Device Management** and install the profile.
  3. Turn on full trust under **Settings > General > About > Certificate Trust Settings**. Without this last step
     Safari still warns.

### Android tablets

- **With an MDM** (Android Enterprise: Intune, Google endpoint management, Workspace ONE, ...):
  1. Add `tably-relay-ca.cer` as a **trusted certificate / root certificate** policy for the venue's tablets.
  2. Chrome, and the terminal installed from Chrome, trust it.
- **Without an MDM**:
  1. Copy the file to the tablet.
  2. Open **Settings > Security & privacy > More security settings > Encryption & credentials > Install a
     certificate > CA certificate**. The menu names vary by maker.
- Android lets apps decide whether to trust certificates the user or MDM added. **Chrome does**, which is all the
  terminal and kitchen screen need. A future Android app wrapping the terminal would have to allow them in its
  network security config.

### Windows tablets or laptops

- With Intune: a **Trusted certificate** profile, destination store **Computer certificate store - Root**.
- With Group Policy: **Computer Configuration > Windows Settings > Security Settings > Public Key Policies >
  Trusted Root Certification Authorities > Import**.

### Check each tablet

Open the Relay's address from the console footer on the tablet.

- It loads with a padlock and no warning.
- The certificate details show the issuer **Tably Relay CA**.
- The terminal can then be added to the home screen.

### Before the first pilot

1. **The Tably CA can only sign Relay names** (done). It carries a critical **name constraint**: it permits only
   the Relay domain (`RELAY_DOMAIN` and its subdomains) and excludes every IP address. Even with a stolen CA key,
   a certificate for any other site is refused by the tablets, as the TLS clients enforce the constraint (a test
   signs `shop.example.com` with the CA key and checks the handshake fails).
   - The API refuses to start with a CA that isn't limited to exactly its `RELAY_DOMAIN`.
   - The domain is fixed when the CA is made, so choose the production Relay domain first. Changing it later
     means a new CA, reinstalled on every tablet.
2. **Keep the CA key out of reach.**
   - `RELAY_CA_KEY` belongs only in the API's secret store.
   - Make the production CA offline with `pnpm --filter @tably/api relay:ca <relay domain>`, then delete the local
     copy.
3. **If the CA key ever leaks:**
   1. Make a new CA.
   2. Push the new certificate to the tablets and remove the old one.
   3. Have every Relay get a new certificate. Today that means revoking and re-pairing it; a "renew now" command
      would be the better tool.

## Part 2: plan for unmanaged tablets (public CA)

**Goal:** a venue can use any tablet out of the box, with nothing to install.

**Approach:** issue each Relay's certificate from a publicly trusted CA through ACME (Let's Encrypt, or a
commercial ACME CA) with the **DNS-01** challenge, done by the cloud. The Relay doesn't change how it asks: the
issuer behind `RelayCertificateIssuer` changes.

### Steps

1. **A dedicated domain** for Relays, separate from the product's own domain. Rate limits, the public log entries
   and router rebinding exceptions then concern only that domain. Its DNS must be at a provider with an API.
2. **Wildcard DNS for the online case.** The domain's DNS answers `a-b-c-d.r<id>.<domain>` with `a.b.c.d`, the
   address written in the name (like sslip.io), with a long TTL. Offline lookups still need the local options in
   [venue-network.md](venue-network.md).
3. **Proof of key: a CSR instead of a bare public key.** An ACME CA wants a certificate signing request signed by
   the certificate's own key. The Relay keeps that key, so `POST /relay/certificate` changes to carry a CSR, which
   the Relay builds with the same `node:crypto` DER code. The cloud then:
   1. checks the CSR names `*.r<id>.<domain>` for the calling Relay;
   2. creates the ACME order;
   3. writes the `_acme-challenge.r<id>.<domain>` TXT record through the DNS provider's API;
   4. waits for validation and finalizes;
   5. returns the certificate **with its intermediate chain**. The Relay serves the whole chain, and `ca` is no
      longer needed.
4. **Renewal.** Public certificates are getting shorter: Let's Encrypt is moving below 90 days. Renew at a
   third of the lifetime left rather than a fixed 30 days, and retry with backoff, because the cloud's call to the
   CA can fail.
5. **Rate limits.**
   - Let's Encrypt allows 50 new certificates per registered domain per week.
   - One certificate per Relay, renewed roughly every 60 days, covers about 400 Relays within that limit.
   - Past that, ask Let's Encrypt for a higher limit or use a commercial ACME CA. Queue issuance in the cloud
     (BullMQ) instead of doing it inside the Relay's request.
6. **Public logs.** Every public certificate goes into Certificate Transparency logs, so the Relay domain and each
   Relay's id become public. Venue addresses don't (they are not in the certificate). That is acceptable, but
   don't put a venue or business name in the name.
7. **Rollout.**
   - Choose the issuer per environment, or per organisation: keep the Tably CA for fleets that are managed anyway,
     and use the public CA for the rest.
   - Existing Relays move over at their next renewal, or with a "renew now" command.

Nothing in code changes for this yet: this is the plan.
