// CdpPeer over a WebSocket: Agent Chrome's DevTools address, or the
// extension's relay.
import WebSocket from "ws";
import { CdpPeer } from "./cdpPeer";

export { CdpTimeout } from "./cdpPeer";

export class CdpConnection extends CdpPeer {
  private constructor(private readonly ws: WebSocket) {
    super();
    ws.on("message", (data) => this.onMessage(String(data)));
    ws.on("close", () => this.handleClose());
    ws.on("error", () => this.handleClose());
  }

  static connect(url: string, timeoutMs = 10_000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: timeoutMs });
      ws.once("open", () => resolve(new CdpConnection(ws)));
      ws.once("error", (err) => reject(err));
    });
  }

  protected write(text: string): void {
    this.ws.send(text);
  }

  protected hangUp(): void {
    this.ws.close();
  }
}
