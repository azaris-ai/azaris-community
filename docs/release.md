# Release checklist

Source and desktop installers have separate release reviews. Azaris LLC licenses its Community code under [Apache 2.0 with the Commons Clause v1.0](../LICENSE). Describe it as source-available in release materials.

## Check the candidate

Run these commands from the project root on the commit under review.

```sh
make setup
make verify
make verify-live
python3 scripts/preflight.py --release
python3 -B scripts/review_history.py
python3 -B scripts/refresh_toolkits.py --check
```

- `make preflight` checks tracked and staged files for private material, machine paths, build outputs, unsafe Compose bindings and required documentation. It warns if no license exists. Release mode fails when the root license or required docs are missing or untracked.
- With Gitleaks installed, preflight also checks staged changes and Git history. Verify the full-history scan in CI and confirm both Community checks jobs pass.
- The managed smoke test runs in a disposable network-disabled container. Verify a real model reply separately with a dedicated test account off stream.

## Prepare a separate source candidate

From a clean, reviewed commit, run `python3 -B scripts/source_candidate.py ../community-review.zip`.
The ZIP contains tracked source only. It replaces provider artwork without a recorded redistribution
license with generic initials and regenerates the notices. Official desktop packaging rejects the
originals while their licenses are unresolved. Verify remaining marks separately.

Extract the ZIP in an empty directory. In the extracted project run `git init` and `git add .`,
then rerun the checks above on that tree. Record the original commit and archive digest privately.
Keep the original repository private because its history still contains the artwork. After approval,
create the public repository with a fresh initial commit from the reviewed files. Review future
changes against that baseline and keep private history out of public updates.

For a candidate without third-party provider and model artwork, use
`python3 -B scripts/source_candidate.py --generic-icons ../community-generic.zip`.
This leaves the private app unchanged. Review provider names and the remaining first-party branding separately.

To rehearse the first public checkout, use
`python3 -B scripts/source_candidate.py --public-repo OWNER/REPO ../community-source.zip`
with the intended GitHub project. This keeps the integration and model logos that have a recorded license, puts initials in place of the other integration logos, downloads no logos, and updates the feedback
and contributor links and Go module path, and prepares the README for source readers.
It writes a local ZIP only. Check the destination and enable issues before distributing.
Keep the existing repository private. Review the first commit from a clean clone before any push.

For a separate copy of the modified Honcho service, follow the [source export instructions](../integrations/honcho/README.md).
Run `python3 -B scripts/check_honcho_source.py --archive honcho-source.tar.gz --upstream honcho-upstream.tar.gz`
with the new export and the unmodified pinned tarball. Keep the export and checksum alongside the review record.
See the [third-party review](third-party-review.md) for scope and open items. The export does not include user settings or model weights.

To rehearse without provider credentials, start a fresh Local workspace and run
`python3 scripts/local_memory_smoke.py --routine`. This creates a temporary Ollama agent, checks memory recall,
installs Clear Writing Editor and verifies a single scheduled rewrite with no browser attached. It deletes the test agent afterward.
A hosted account test still needs its own credentials and spending approval.

## Review before publication

- [ ] Confirm rights to existing contributions and review the [contributor agreement](../CONTRIBUTING.md), [trademark policy](../TRADEMARKS.md) and [separate Honcho terms](../integrations/honcho/README.md) with counsel before public distribution. Check the installer and shared UI package include the complete combined license. Remove private preview wording only when publication is approved.
- [ ] Follow the [private history review](history-review.md) for all branches and tags. Inspect removed paths, test fixtures, public contacts and commit metadata. Record rights to pre-agreement contributions separately. Git attribution alone cannot establish ownership. Keep a signed record that Azaris LLC owns, or may publish and use in paid Cloud, the work of each author, employee, contractor and company, and that Code By Cutting, LLC may sign for it.
- [ ] Review the [third-party inventory](../THIRD_PARTY_NOTICES.md), including the Honcho changes, logo permissions and catalog sources. After changing dependencies, assets or the desktop version, run `python3 scripts/third_party.py --write` and review the diff. `make verify` checks the inventory offline.
- [ ] Inspect the installed license texts with `python3 scripts/third_party.py --texts notices.txt` after installing both web and desktop dependencies. Resolve missing texts before release. The updater uses a [local replacement](../apps/desktop/vendor/lazy-val/README.md) for `lazy-val`. Tests compare the installed and packed files to their reviewed sources. Official packaging blocks on missing npm license texts. Check the packaged notices through **Help → Show Third-Party Notices**.
- [ ] Attach `honcho-source.tar.gz` (`sh scripts/local-memory.sh source`) to the GitHub release and check it with `scripts/check_honcho_source.py`. **Settings → Account** and the Honcho notes point people there.
- [ ] Before publishing a new Hermes base image, update [its sources](hermes-image.md). Never publish a built Live image: it contains Claude Code, which only Anthropic may distribute.
- [ ] Record an export review for the source, images and installers. Publicly available source with standard encryption, which is all this project uses, needs no notice under [15 CFR 742.15(b)](https://www.law.cornell.edu/cfr/text/15/742.15). Have counsel confirm it for the installers.
- [ ] Verify loopback-only ports, volume boundaries and container restrictions against the [trust model](../SECURITY.md). Run `make verify-live`, which tries to cross the agent boundaries from inside an agent's commands.
- [ ] For [desktop](desktop.md) releases, build on each supported OS, verify signatures and notarization where applicable, and test first launch, upgrades, shutdown and data retention. Confirm Replay runs offline without Docker.
- [ ] Check the [launchers](launcher.md) on macOS and Windows with a fresh checkout and confirm an existing Live workspace stays untouched.
- [ ] Off stream, verify a real reply using a dedicated account and an approved spend limit. On an agent with no connected tools, install **Clear Writing Editor** and schedule a single rewrite of a fictional sentence. Confirm a single result after closing and reopening the browser. Delete the routine and remove the test credentials.
- [ ] Complete a [stream rehearsal](streaming.md) using a fresh browser profile.
- [ ] Record maintainer sign-off on the exact source archive and initial public commit.

## Record the decision privately

Keep the following evidence outside the repository. Record the reviewed commit, date, reviewer and decision for each item. Recheck changes between that commit and publication.

| Scope | Evidence to keep |
| --- | --- |
| Repository | Full history review, Gitleaks results, clean build and stream rehearsal |
| Rights | Confirmation of existing contributor rights, Cloud usage grant, counsel review of Community terms and Honcho changes |
| Assets | Origin, license and trademark review for each provider and model mark. Replace or remove anything without clearance. |
| Source release | Maintainer approval of the exact commit, visibility change and public wording |
| Desktop release | Separate per-platform installer checksum, notices, signatures, update test and owner approval |

Passing automated checks establishes neither legal clearance nor permission to publish. A public source release and an installer rollout have separate decisions.

## Desktop installers

The app is called **Azaris**, and Azaris Community is the source project. On a Mac, previews install as `Azaris Preview.app` and official releases as `Azaris Desktop.app`, because the App Store app already uses `Azaris.app`. An official release replaces the existing hosted Mac app. The Mac release build therefore stops with an error until it includes all of Mac access: its code, the helper, both background service files and, on Apple silicon, the hosting service. The hosting service is built from `services/azarisd`, and the two service files are in `apps/desktop/mac/resources/host`. The build checks for them before it starts and again in the packaged app. Previews never include the hosting service, and Windows and Linux include no Mac access at all.

Use a native host for each target. Keep the CPU architecture of Node, Electron and Go aligned. Run `make setup` and `npm --prefix apps/desktop ci` first. Leave port 3214 free for the Replay smoke test.

- For private testing, use `make desktop-package` or manually dispatch the **Desktop preview** workflow in the private repository. The workflow builds one generic-icon ZIP, checks its digest on every runner and tests Replay from the packaged app. The private source and preview installers expire after three days.
- To test Developer ID signing locally on a Mac, run `npm --prefix apps/desktop run package-signed-preview`. This signs the app, bundled Replay server and DMG with the keychain identity. It skips notarization, the updater and publication. Keep these builds internal.
- For distribution, set a new stable desktop version and commit the manifest and lockfile. From a clean release checkout, run `npm --prefix apps/desktop run package-release`. This runs release preflight. The Mac release command submits the app and DMG to Apple, so obtain approval for notarization first. All platforms leave a local review bundle and never upload it to a public host. Every build opens production Cloud except `package-signed-preview`, which opens beta. The build reads the packaged app back and stops if its Cloud stamp is wrong. Archive a previous build before repeating the same version.

### App identity

`apps/desktop/identity.cjs` holds every name that saved data or another program depends on. The build stamps the packaged app, and only an official Mac release gets the first column. The build then reads the packaged app back and stops if a name, link scheme, update feed, macOS permission message, Electron fuse or main-process file is wrong, or if a Mac build lacks the Mac access code or its helper. An Electron upgrade that adds a fuse also stops it, until `verify-package.cjs` records the reviewed state.

| | Official Mac release | Mac preview or source checkout | Windows and Linux |
| --- | --- | --- | --- |
| App ID | `ai.azaris.desktop` | `ai.azaris.community` | `ai.azaris.community` |
| Mac app or program name | Azaris Desktop | Azaris Preview | Azaris |
| Data folder and keychain item | Azaris | Azaris Community | Azaris Community |
| Sign-in links | `azaris-desktop` | `azaris-community` | `azaris-community` |
| Cloud session | `persist:azaris-web` | `persist:community-cloud-*` | `persist:community-cloud-*` |
| Update feed | `desktop/updates` | None | None |
| Runs Cloud agents on the Mac | On Apple silicon | No | No |
| Crash reports | Only with Mac access on | No | No |
| Chrome extension | From the Chrome Web Store | Built from `apps/chrome-extension` | None |

Never change the first column. It matches the hosted Mac app, and a different name signs people out and resets their macOS permissions.

### Signing setup

Keep signing credentials outside the checkout. Never use them on an unreviewed pull request or on stream.

- **macOS** needs a Developer ID Application identity in the keychain. For both signed previews and official releases, set `CSC_NAME` to the approved publisher including the team ID, for example `Example LLC (ABCDEFGHIJ)`. Omit the `Developer ID Application:` prefix. Check `security find-identity -v -p codesigning` locally. The build requires one exact match. For official releases also set `APPLE_API_KEY` to the path of the App Store Connect key and supply `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. Set `AZARIS_REPORTS_DSN` to the crash report address. The build puts it into the Mac access code and never prints it. It isn't in the source, and other builds stop if they contain one. The release build validates the notarization tickets on the app, extracted update ZIP and DMG. It also checks that the helper, the hosting service and `limactl` are signed by the same team with the hardened runtime, and that macOS will treat the app as the one people already gave permissions to.
- **Windows x64** uses `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for the signing certificate. PowerShell checks the NSIS installer's Authenticode status. Verify the expected publisher on a clean machine.
- **Linux x64** needs GnuPG with a signing key and `AZARIS_GPG_FINGERPRINT`. Publish the armored detached signature beside the AppImage and distribute the verification fingerprint independently.

### Review and publish

1. Review only the `review/` directory of a completed release build under `apps/desktop/dist/release-<target>-<version>/`. Check the full commit in `source.json` against the approved commit. Verify the listed SHA-256 hashes of the installer and companion files. Require the final `community-releases.json` file. Both JSON files are private review material. Only an official release build produces them. Confirm that each installer opens on its intended platform, runs Replay offline and preserves existing workspaces on upgrade.
2. On a private test feed, rehearse a Mac upgrade from the preceding signed version. Check both architectures, signature rejection, opting out and cancellation with unsaved work. Follow the [Mac access checks](#mac-access-checks) too. Respect the app's exact feed URL check. Never point a customer build at staging.
3. After approval, copy the contents of `releases/<version>/` to the matching path under the Community download origin. Never overwrite published versions. Fetch each public installer and verify its size, SHA-256 and signature before merging its entry from `community-releases.json` into the website's approved catalog.
4. Both kinds of Mac read one manifest from `https://azaris-downloads.t3.tigrisfiles.io/desktop/updates`, the folder the hosted Mac app already uses. Build the same commit on an Apple silicon and an Intel host, then join the two review bundles:

   ```sh
   cd apps/desktop
   node update-manifest.cjs ARM64_REVIEW X64_REVIEW ../../mac-updates --staging 10
   ```

   It checks both bundles against their `source.json`, refuses builds from different commits, and writes the two ZIPs, their blockmaps and `latest-mac.yml`. It uploads nothing. `--staging` sets the percentage of Macs that get the update. Leave it out for everyone.
5. Upload the ZIPs and blockmaps before `latest-mac.yml`. Verify each ZIP's SHA-512 against the manifest. Publish the manifest last with revalidation enabled, and never publish one that lists a single kind of Mac. Keep the previous files for existing installations. To stop a rollout, restore the previous manifest. Already updated machines need a higher, corrected version.

### Nightly and regular Mac releases

GitHub Actions can do all of the above for Macs. **Nightly** builds, signs, notarizes and publishes each merge to `main` for people who chose **Azaris → Get Nightly Updates**. **Release** gives a nightly build to everyone. It copies the files nightly users already run, so nothing is built twice.

- **Versions.** A nightly takes `major.minor` from `apps/desktop/package.json` and the run number as its patch, for example `0.8.37`. Regular versions therefore skip numbers. To start a new series, raise `major.minor` in a pull request. Don’t rename or recreate `nightly.yml`, because the run number would start again at 1.
- **Timing.** Building starts right after the merge, next to Community checks. Nothing is published unless those pass. Merges during a build share the next one. Changes to documentation alone don’t start one.
- **No Mac free.** When GitHub has no Mac for a build or for the checks, **Retry without a Mac** runs that part again, up to twice. A build or check that ran and failed is not repeated.
- **Releasing.** Run **Release** from the Actions page. It settles the version, shows it with its commit, and waits for a maintainer’s approval. Start with a small share of Macs, then run it again with the same version and a higher one.
- **Stopping.** Set `NIGHTLY_RELEASES` to `false` to stop nightlies. To stop a regular release, put back the previous `latest-mac.yml`, which the run’s log shows. Macs that already updated need a higher version.
- **First regular release.** The regular feed still has the hosted Azaris Desktop app. Releasing replaces it for every customer, so the run refuses unless that box is ticked. Finish the review above first, including the upgrade rehearsal.

Set this up once, in this order:

1. Create the public `azaris-nightly` bucket with a key that can write to nothing else. The app’s nightly address names it, so do this before anyone gets a build with the menu item.
2. Create three environments in the repository settings and allow only the `main` branch in each.

   | Environment | Secrets | Approval |
   | --- | --- | --- |
   | `signing` | `MAC_CERTIFICATE` (the `.p12` file in base64), `MAC_CERTIFICATE_PASSWORD`, `MAC_PUBLISHER` (the `CSC_NAME` above), `APPLE_API_KEY` (the text of the `.p8` file), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `AZARIS_REPORTS_DSN` | None |
   | `nightly` | `NIGHTLY_FEED_KEY_ID`, `NIGHTLY_FEED_KEY_SECRET` | None |
   | `stable` | `STABLE_FEED_KEY_ID`, `STABLE_FEED_KEY_SECRET` | The maintainers who may release. Turn off administrator bypass. |

3. If GitHub’s own Macs are slow to start, set the variables `MAC_ARM_RUNNER` or `MAC_INTEL_RUNNER` to another runner.
4. Set the variable `NIGHTLY_RELEASES` to `true`.

Anyone who can merge to `main` can change what a nightly contains, and administrators can change these settings. Keep both groups small and require two-factor sign-in.

### Mac access checks

`make check-mac` type-checks, tests and builds the Mac access code. `node --test apps/desktop/test/no-opt-in.test.cjs` runs the app's main process without the opt-in and fails if it writes, starts, opens or sends anything. Check the rest by hand with signed builds and a test account:

- Update a Mac that runs the previous hosted app. It should open Cloud, still signed in and connected, with the same switches and folders. macOS should not ask for any permission again.
- Do the same on a Mac that runs Cloud agents itself. The agents should keep running through the update and after a restart of the Mac.
- Let an update install while nobody is at the Mac. No window should appear afterwards.
- On a clean Mac, use only a local workspace for a while. There should be no permission prompt, login item, `azaris-helper` process or browser host file.
- In that workspace, open **Settings → Your computer** and turn it on. Every switch should be off, and Cloud should still say it has no access. Turn on each tool in turn, ask an agent to use it, answer the question, then pause and quit.
- Accept Cloud’s offer on a clean Mac. Every switch should be off. Turn on each tool in turn, then pause, disconnect and quit.
- Check the Chrome extension from the Chrome Web Store, both with a signed release and after an update.

### Cloud preview checks

Start with the [offline desktop rehearsal](cloud-rehearsal.md) using `node scripts/cloud_rehearsal.cjs`.
It uses synthetic accounts and payment responses. The following checks still require a dedicated beta environment.

- Use a dedicated beta account off stream. Open a local workspace first, then check Cloud login, signup, account confirmation, cancellation and session clearing in a packaged build. Confirm that the local chat and agent profile stay unchanged.
- Confirm the installed app handles its own sign-in scheme. Try the browser handoff on each supported OS. Test an expired request and reuse after a completed handoff. Neither should sign the app in.
- In a signed Mac build, start voice in Cloud. macOS should ask for the microphone then and not before. Allow it and check that the agent hears you, then deny it in System Settings and check that Cloud reports it. Both `entitlements.mac.plist` and `entitlements.preview.plist` need the audio input entitlement.
- In the same build, open a Live workspace and start voice there. Check the download, one dictated message, **Listen** on a reply, and a conversation in which you interrupt the agent, approve something aloud, and move to **Speak** and back. Use laptop speakers without headphones, so an echo would show.
- Check a notification, a copied message, a download, live view, an agent terminal, a file preview in its own window, a link to another site, an email link and connecting one app. Turn off the network, open Cloud and check that it recovers by itself.
- Verify the billing environment and Stripe test mode before a checkout rehearsal. Use only test payment methods. Check successful and canceled returns, payment challenges, and opening an existing subscription. Verify billing state with the hosted service.
- With a fictional Local or Live agent, export the defaults and then each optional section. Check that the JSON omits chats, secrets, notebooks, learned facts and agent IDs. Verify that edits clear consent and opening import passes no local path or profile.
- In Cloud beta, preview and cancel before trying a real creation with the fictional profile. Verify name conflicts, plan limits and separate agents. Check the new agent’s Files and confirm that later local edits stay local. Remove test files and test agents afterward.
- Every build opens `https://azaris.ai` except `package-signed-preview`, which opens beta for these checks. Before the first official release:
  - Check Community browser sign-in against hosted production on Windows and Linux. Its `communityCloud` flag has been on there since December 25, 2026. The official Mac release uses the Azaris Desktop sign-in and doesn't need the flag. Email and password sign-in does not use that page.
  - Decide whether to enable profile import. Production needs the hosted import page and API route first. Then set `importProfiles` in `apps/desktop/cloud-target.cjs`, remove the beta check in `cloud.cjs` and update the workspace links and wording. Until then the app explains that import isn’t available.
  - Review the workspace copy that still says **Desktop beta**, then test the signed release candidate with a dedicated production account. Check that its session starts clean and beta cookies stay separate.
