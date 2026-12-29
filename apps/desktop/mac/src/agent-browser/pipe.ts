// Chromium's own debugging pipe (--remote-debugging-pipe): JSON messages, each
// ended by a zero byte. No port, so nothing else on this computer can connect,
// and Chromium quits when the pipe closes.
import type { Readable, Writable } from "node:stream";
import { CdpPeer } from "../browser/cdpPeer";

export class PipeConnection extends CdpPeer {
  private rest: Buffer[] = [];

  constructor(
    private readonly to: Writable,
    from: Readable,
  ) {
    super("The browser closed. Try again to open it.");
    from.on("data", (chunk: Buffer) => {
      let start = 0;
      for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
        const text = Buffer.concat([...this.rest, chunk.subarray(start, end)]).toString("utf8");
        this.rest = [];
        start = end + 1;
        this.onMessage(text);
      }
      if (start < chunk.length) this.rest.push(chunk.subarray(start));
    });
    from.on("close", () => this.handleClose());
    from.on("error", () => this.handleClose());
    to.on("error", () => this.handleClose());
  }

  protected write(text: string): void {
    this.to.write(text + "\0");
  }

  protected hangUp(): void {
    this.to.end();
  }
}
