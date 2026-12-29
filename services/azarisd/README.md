# azarisd

The Mac hosting daemon. It runs Azaris Cloud agents on the owner's own Mac, each in a container inside one Linux VM. Like the rest of this project it is source-available under the [project license](../../LICENSE).

Hosting is off until the owner sets it up, and only the official Mac app can do that. The daemon checks the caller's code signature and Electron fuses, so preview and source builds are refused. They ship no daemon, no launchd plists and nothing under `/Library`. Local agents don't use this program.

| Part | What it does |
| --- | --- |
| `azarisd` | Root supervisor, started by launchd. Creates the `_azarishost` account, copies Lima and starts the two unprivileged jobs. |
| `azarisd serve` | Runs as `_azarishost`. Manages the VM and its agents, answers the app on a unix socket and holds one outbound tunnel to Azaris Cloud. |
| `internal/hostipc` | The app's socket protocol and the checks on who is calling |
| `internal/hostinstall` | Setup and updates as root. The app removes it all again. |
| `internal/hostruntime` | The Lima VM and the containers in it |
| `internal/hostbundle`, `internal/hosttunnel` | The agent bundle and tunnel formats shared with Azaris Cloud |

## Test

```sh
go vet ./...
go test ./...
```

The tests need no VM, root or network. The signature checks need a Mac.

Installed daemons, the app and Azaris Cloud update at different times. The `wire_test.go` files pin the formats, paths, labels and account names they share. If one fails, the change breaks Macs already in use. Do not update the expected value without a migration.

## Build

`apps/desktop/mac/scripts/build-host.mjs` stages the daemon and a pinned Lima release in `apps/desktop/dist-host`. Only an official Mac release needs it.
