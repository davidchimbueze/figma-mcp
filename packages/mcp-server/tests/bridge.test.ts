import { describe, it, expect, afterEach } from "vitest";
import { WebSocket } from "ws";
import net from "node:net";
import { FigmaBridge } from "../src/bridge.js";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error("Timed out waiting for condition"));
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

describe("FigmaBridge Hub-and-Spoke & Security", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const originalSecret = process.env.FIGMA_BRIDGE_SECRET;

  afterEach(async () => {
    if (originalSecret === undefined) {
      delete process.env.FIGMA_BRIDGE_SECRET;
    } else {
      process.env.FIGMA_BRIDGE_SECRET = originalSecret;
    }
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("handles Hub-and-Spoke handshake, command routing, and Hub failover promotion", async () => {
    const port = await getFreePort();
    const hub = new FigmaBridge(port);
    await hub.start();
    cleanups.push(() => hub.stop());

    expect(hub.getStatus().mode).toBe("hub");

    const spoke = new FigmaBridge(port);
    await spoke.start();
    cleanups.push(() => spoke.stop());

    expect(spoke.getStatus().mode).toBe("spoke");

    const pluginWs = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: { Origin: "https://www.figma.com" },
    });
    cleanups.push(() => {
      if (pluginWs.readyState === WebSocket.OPEN || pluginWs.readyState === WebSocket.CONNECTING) {
        pluginWs.close();
      }
    });
    await waitForOpen(pluginWs);

    pluginWs.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && msg.action) {
        pluginWs.send(
          JSON.stringify({
            id: msg.id,
            success: true,
            data: { echo: msg.params?.value ?? msg.action },
          })
        );
      }
    });

    pluginWs.send(
      JSON.stringify({
        type: "plugin_handshake",
        payload: {
          fileName: "Test Design",
          currentPage: "Page 1",
          editorType: "figma",
        },
      })
    );

    await waitUntil(() => hub.getStatus().connected && spoke.getStatus().connected);

    expect(hub.getStatus().fileName).toBe("Test Design");
    expect(spoke.getStatus().fileName).toBe("Test Design");

    const hubRes = await hub.sendCommand<{ echo: string }>("ping", { value: "from-hub" });
    expect(hubRes.echo).toBe("from-hub");

    const spokeRes = await spoke.sendCommand<{ echo: string }>("ping", { value: "from-spoke" });
    expect(spokeRes.echo).toBe("from-spoke");

    // Stop Hub and verify Spoke promotes itself to Hub
    await hub.stop();
    await waitUntil(() => spoke.getStatus().mode === "hub", 5000);
    expect(spoke.getStatus().mode).toBe("hub");
  }, 10000);

  it("rejects untrusted WebSocket origins and enforces FIGMA_BRIDGE_SECRET", async () => {
    const port = await getFreePort();
    process.env.FIGMA_BRIDGE_SECRET = "super-secret-token";

    const hub = new FigmaBridge(port);
    await hub.start();
    cleanups.push(() => hub.stop());

    // 1. Untrusted Origin should be rejected
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}?token=super-secret-token`, {
          headers: { Origin: "https://evil.example.com" },
        });
        ws.once("open", () => {
          ws.close();
          resolve();
        });
        ws.once("error", reject);
        ws.once("unexpected-response", (_req, res) => {
          reject(new Error(`Rejected with status ${res.statusCode}`));
        });
      })
    ).rejects.toThrow();

    // 2. Missing/invalid secret should be rejected
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}?token=wrong-token`, {
          headers: { Origin: "https://www.figma.com" },
        });
        ws.once("open", () => {
          ws.close();
          resolve();
        });
        ws.once("error", reject);
        ws.once("unexpected-response", (_req, res) => {
          reject(new Error(`Rejected with status ${res.statusCode}`));
        });
      })
    ).rejects.toThrow();

    // 3. Valid Figma origin + valid secret should connect
    const validWs = new WebSocket(`ws://127.0.0.1:${port}?token=super-secret-token`, {
      headers: { Origin: "https://www.figma.com" },
    });
    cleanups.push(() => validWs.close());
    await waitForOpen(validWs);
    expect(validWs.readyState).toBe(WebSocket.OPEN);
  });

  it("preserves sequential command queue ordering under concurrent requests", async () => {
    const port = await getFreePort();
    const hub = new FigmaBridge(port);
    await hub.start();
    cleanups.push(() => hub.stop());

    const pluginWs = new WebSocket(`ws://127.0.0.1:${port}`, {
      headers: { Origin: "https://www.figma.com" },
    });
    cleanups.push(() => pluginWs.close());
    await waitForOpen(pluginWs);

    const receivedOrder: number[] = [];
    pluginWs.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && msg.action) {
        receivedOrder.push(msg.params.seq);
        pluginWs.send(
          JSON.stringify({
            id: msg.id,
            success: true,
            data: { seq: msg.params.seq },
          })
        );
      }
    });

    pluginWs.send(
      JSON.stringify({
        type: "plugin_handshake",
        payload: { fileName: "Queue Test", currentPage: "Page 1", editorType: "figma" },
      })
    );
    await waitUntil(() => hub.getStatus().connected);

    const results = await Promise.all([
      hub.sendCommand<{ seq: number }>("ping", { seq: 1 }),
      hub.sendCommand<{ seq: number }>("ping", { seq: 2 }),
      hub.sendCommand<{ seq: number }>("ping", { seq: 3 }),
      hub.sendCommand<{ seq: number }>("ping", { seq: 4 }),
      hub.sendCommand<{ seq: number }>("ping", { seq: 5 }),
    ]);

    expect(receivedOrder).toEqual([1, 2, 3, 4, 5]);
    expect(results.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]);
  });
});
