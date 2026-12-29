# Pro Licences, Signing & Releases

## 1. Float Pro via Dodo Payments

Float is free and MIT licensed. The signed `.dmg` is free to download. Float Pro is a $4.99 one-time unlock sold through Dodo Payments, with licence keys enabled on the product.

- The checkout link is `DODO_CHECKOUT_URL` in [`src/utils/license.ts`](src/utils/license.ts). Do not replace it with a placeholder.
- The same file activates a key against Dodo's public licence API (`live.dodopayments.com`) and caches the result in `localStorage`, so notes work offline.

---

## 2. Apple Code Signing & Notarization

To distribute a native macOS app outside the App Store without Gatekeeper warnings, Apple requires two steps:
1. **Code Signing**: Signing your `.app` with an Apple **Developer ID Application** certificate.
2. **Notarization**: Uploading your app bundle to Apple's **Notary Service**, which scans it for malware and attaches an authentic cryptographic "staple" ticket.

---

### Step-by-Step Apple Signing Setup

#### Step 1: Join Apple Developer Program
- Enroll at [developer.apple.com/programs](https://developer.apple.com/programs/) ($99/year).
- Note your 10-character **Team ID** (e.g. `ABC1234XYZ`).

#### Step 2: Create Developer ID Application Certificate
1. Open **Keychain Access** on your Mac.
2. Go to **Keychain Access &rarr; Certificate Assistant &rarr; Request a Certificate from a Certificate Authority...**
3. Save the `.certSigningRequest` file to disk.
4. Go to [developer.apple.com &rarr; Certificates](https://developer.apple.com/account/resources/certificates/list).
5. Click **+** and choose **Developer ID Application**.
6. Upload the CSR and download the `.cer` file.
7. Double-click the downloaded certificate to install it in your Keychain.
8. Verify your certificate name in Terminal:
   ```bash
   security find-identity -v -p codesigning
   # Output: "Developer ID Application: Your Name (ABC1234XYZ)"
   ```

#### Step 3: Create an App-Specific Password for Notarization
1. Log in to [appleid.apple.com](https://appleid.apple.com).
2. Go to **Sign-In and Security &rarr; App-Specific Passwords**.
3. Generate a password labeled `tauri-notary` (e.g., `abcd-efgh-ijkl-mnop`).

---

### Local Production Build & Sign (macOS)

For an unsigned local build, run `npm run tauri build -- --no-sign`. A signed build needs the updater key as well as the Apple variables:
```bash
export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/float-updater.key"
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (ABC1234XYZ)"
export APPLE_ID="your-apple-id@email.com"
export APPLE_PASSWORD="abcd-efgh-ijkl-mnop"
export APPLE_TEAM_ID="ABC1234XYZ"

npm run tauri build
```
Tauri v2 will automatically:
1. Compile your optimized release binary.
2. Sign the `.app` using `src-tauri/entitlements.plist` with Hardened Runtime enabled.
3. Package it into a `.dmg`.
4. Upload to Apple's `notarytool`, wait for approval, and staple the ticket.
5. Sign the updater archive with `TAURI_SIGNING_PRIVATE_KEY`.

---

### Automated GitHub Actions CI/CD Pipeline

We have configured [`.github/workflows/release.yml`](.github/workflows/release.yml).

To enable 1-click releases:
1. Export your Developer ID Certificate from Keychain Access as a `.p12` file.
2. Base64-encode it:
   ```bash
   base64 -i Certificate.p12 | pbcopy
   ```
3. Add the following **Secrets** in your GitHub repository (**Settings &rarr; Secrets and variables &rarr; Actions**):
   - `APPLE_CERTIFICATE`: *(pasted base64 string)*
   - `APPLE_CERTIFICATE_PASSWORD`: *(password you set on the .p12)*
   - `APPLE_SIGNING_IDENTITY`: `"Developer ID Application: Your Name (ABC1234XYZ)"`
   - `APPLE_ID`: `your-email@example.com`
   - `APPLE_PASSWORD`: `abcd-efgh-ijkl-mnop`
   - `APPLE_TEAM_ID`: `ABC1234XYZ`
   - `TAURI_SIGNING_PRIVATE_KEY`: *(contents of `~/.tauri/float-updater.key`)*
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: leave unset, because the key has no password.

Release with `just release patch`, never with a hand-made tag. It bumps every manifest, so the tag matches the app version, and the release workflow fails when they differ.

---

## 3. Release credentials inventory (no secret values here)

| What | Where it lives | Used by |
| :--- | :--- | :--- |
| Developer ID Application certificate, Rohith Gilla (7D2V3RM56T) | macOS login keychain on the dev Mac; exported copy in GitHub secrets `APPLE_CERTIFICATE` + `APPLE_CERTIFICATE_PASSWORD` | Code signing in CI and local `tauri build` |
| Apple ID for notarisation | gillarohith@gmail.com. App-specific password `float-notary` in 1Password and in GitHub secret `APPLE_PASSWORD`; keychain profile `float-notary` on the dev Mac (`xcrun notarytool --keychain-profile float-notary`) | Notarisation in CI and locally |
| Updater signing keypair | `~/.tauri/float-updater.key` (private, no password) and `.key.pub` on the dev Mac; private key in GitHub secret `TAURI_SIGNING_PRIVATE_KEY`; public key in `src-tauri/tauri.conf.json` | Signing `latest.json` so installed apps trust updates |
| Team ID and identity string | GitHub secrets `APPLE_TEAM_ID`, `APPLE_SIGNING_IDENTITY` | CI |
| Homebrew tap deploy key (can write only to `Rohithgilla12/homebrew-tap`) | `~/.tauri/float-homebrew-tap-deploy-key` on the dev Mac; private key in GitHub secret `HOMEBREW_TAP_DEPLOY_KEY`; public key in the tap repo's deploy keys | `update-homebrew-cask.yml`, which updates the cask when a release is published |

Backup: 1Password item "Float release credentials" in the Employee vault of fusang.1password.com holds the Developer-ID-only p12 and its password (identical to the GitHub secrets), both updater key files, and the identity, team, and Apple ID. Restore steps are in the item's notes. Never regenerate the updater key: installed apps only accept updates signed by it.

Release: `just release patch` (or `minor`, `major`, `X.Y.Z`) bumps the version in every manifest and lockfile, commits, tags `vX.Y.Z`, and pushes; the workflow then drafts the GitHub release. `just publish` waits for that build, checks the feed version, notarisation, and Gatekeeper, and publishes the draft to go live. `just ship patch` does both.
