# Start Azaris Replay

Start Docker Desktop with Linux containers or a local Docker Engine with Compose v2. The first build needs internet access for images and dependencies. The demo uses fictional data and needs no API key.

| Platform | Start from the repository root |
| --- | --- |
| macOS | Double-click **Start Azaris.command**. If the executable bit was lost during extraction, run `sh "Start Azaris.command"` in Terminal. |
| Windows | With Git for Windows installed, double-click **Start Azaris.cmd**. For a custom Git installation, run `sh "Start Azaris.command"` in Git Bash. |
| Linux | Run `sh "Start Azaris.command"` with curl installed. A desktop session can open the browser via `xdg-open`. |

The launcher checks the local Docker context, port 3210, and the Replay status before opening [Azaris](http://127.0.0.1:3210) in your default browser. It reuses an existing Replay container. If Live or another service owns the port, the launcher stops and leaves that service running.

For a stream, set a clean profile as the default in your demo account first. Confirm **Replay** before sharing the screen. See [stream rehearsal](streaming.md).

Closing the window leaves Replay running. Run `docker compose -f compose.yaml down` in this checkout to stop Replay and reset sample agents and files. Launch it again to build the latest code.
