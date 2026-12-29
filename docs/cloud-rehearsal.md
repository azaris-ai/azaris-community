# Offline desktop Cloud rehearsal

This rehearsal exercises the real desktop main process (`apps/desktop/main.cjs`), Cloud window controller (`apps/desktop/cloud.cjs`), update close guard (`apps/desktop/updater.cjs`) and welcome screen links (`apps/desktop/picker/index.html`) together without external network access, real accounts, credentials, browser launches or real OS user profiles.

## Run locally

From the repository root:

```sh
node scripts/cloud_rehearsal.cjs
```

For machine-readable output:

```sh
node scripts/cloud_rehearsal.cjs --json
```

The same scenarios also run inside the desktop test suite with network primitives mocked to fail on any outbound attempt:

```sh
npm --prefix apps/desktop test
```

## Scenarios covered

Scenarios 1 to 4 run once as an internal signed preview (beta) and once as an official (production) build. Each uses the stamp that `apps/desktop/packaging.cjs` writes for that build.

1. **macOS sign-in handoff (`sign-in-handoff-macos-beta`, `-production`)**: Uses the real Azaris Cloud link parsed from `apps/desktop/picker/index.html`, verifies lazy session creation (`persist:community-cloud-beta` or `persist:community-cloud-prod`), intercepts OAuth to open `/desktop/signin?s=...` on the build’s own Cloud host, delivers a synthetic `azaris-community://signin?...` callback via `open-url`, verifies `/auth/continue` confirmation protection and completion, and rejects replayed and 10-minute-expired links with no token leakage.
2. **Windows/Linux handoff & dev guard (`sign-in-handoff-win-linux-and-dev-beta`, `-production`)**: Verifies `main.cjs` auto-registers `azaris-community` on packaged non-macOS builds, completes sign-in over `second-instance`, blocks browser handoff when protocol registration fails or `app.isPackaged` is `false`, keeps an unpackaged checkout on production even with a beta stamp, and confirms email/password sign-in remains available.
3. **Plan routing & Stripe checkout (`plan-routing-checkout-and-cancellation-beta`, `-production`)**: Opens `Plans and billing…`, resumes `/app/settings#plan` once after `/auth/continue` -> `/app`, enters `checkout.stripe.com` with Stripe/challenge subframes allowed and loopback blocked, verifies menu clicks do not interrupt checkout, exercises checkout cancellation and `billing.stripe.com` portal return, and confirms `Create a Cloud account…` lands on `/app` without redirecting to plans.
4. **Cancellation surfaces & updater guard (`cancellation-surfaces-and-update-guard-beta`, `-production`)**: Exercises workspace Cloud confirmation cancel, concurrent prompt suppression (`askingAboutCloud`), destroyed source workspace abort, mid-OAuth window close cancel, `/auth/continue` cancel (clearing `resumePath`), two-stage `Clear Cloud sign-in…` cancel (confirm dialog cancel + `Keep editing` on an unsaved Cloud draft before `Discard changes`), and `closeWorkspacesForUpdate` refusing to interrupt an open Cloud window.
5. **Profile import & local data preservation (`profile-import-and-local-preservation-beta`)**: Runs with active Local and Live workspaces and SHA-256-checked synthetic files in a temporary `userData/local` directory, confirms `/__azaris/cloud/import` passes no local file paths or agent data, verifies Cloud cannot reach loopback workspace ports or files, clears Cloud without touching Local/Live partitions or windows, checks Cloud window lifecycle (no quit on local close; picker restored on Cloud close), and confirms local disk files remain byte-for-byte unchanged.
6. **Import on a production build (`profile-import-unavailable-production`)**: Confirms that `/__azaris/cloud/import` shows one explanation, opens no Cloud window or browser and leaves the exported file unchanged, then checks that sign-in from the same workspace still opens production.
7. **Beta vs production isolation (`beta-vs-prod-isolation`)**: Confirms the welcome screen’s only web address is the Docker download and that it doesn’t initialize in-app Cloud, runs beta and production `createCloud` instances side-by-side to verify clean production startup, independent session partitions (`persist:community-cloud-beta` vs `persist:community-cloud-prod`), beta-only `import`, bidirectional cross-origin blocking, non-transferable OAuth handoffs, and independent session clearing.

## Limitations

This offline rehearsal complements — and does **not** replace — the live preview and distribution checks in [release.md](release.md#cloud-preview-checks):

- **Mock Electron & synthetic hosted server**: Does not launch the packaged Electron binary, native macOS `Info.plist` URL registration, Windows/Linux OS scheme handlers, or Chromium renderer processes.
- **No live hosted backend or billing**: Does not contact `beta.azaris.ai`, `azaris.ai`, Supabase/Google/Apple OAuth, or Stripe test mode. Real payment challenges, webhook/subscription state, and hosted agent creation still require a dedicated test account and spending approval off stream.
- **Production is simulated**: The rehearsal applies the release stamp to `main.cjs` in memory. The synthetic server accepts Community browser sign-in on both hosts. Hosted production must enable that sign-in before Google or Apple works in an official release. See the [release checks](release.md#cloud-preview-checks).
- **No packaging/signing coverage**: Installer signing, macOS notarization, and live update feeds are out of scope here.
