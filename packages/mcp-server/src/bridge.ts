import { WebSocketServer, WebSocket } from "ws";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { IncomingMessage } from "node:http";
import {
  BridgeRequest,
  BridgeResponse,
  ConnectedFigmaClientInfo,
  FigmaPluginStatus,
} from "./types.js";
import { logger, logAudit } from "./logger.js";

const MUTATING_ACTIONS = new Set([
  "create_frame",
  "create_rectangle",
  "create_text",
  "set_autolayout",
  "update_node",
  "delete_nodes",
  "duplicate_node",
  "set_stroke",
  "set_text_content",
  "generate_ui_tree",
  "set_prototype_interaction",
  "set_flow_starting_point",
  "batch_link_prototype",
]);

const ALLOWED_WS_ORIGINS = new Set([
  "null", // Figma Desktop plugin iframe origin
  "https://www.figma.com",
  "https://figma.com",
]);

interface PendingRequest {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  startTime: number;
  action: string;
}

interface PluginClientMeta {
  clientId: string;
  fileName?: string;
  currentPage?: string;
  editorType?: string;
  queue: Promise<void>;
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class FigmaBridge {
  private mode: "hub" | "spoke" | "stopped" = "stopped";
  private wss: WebSocketServer | null = null;
  private activePluginClient: WebSocket | null = null;
  private pluginClients = new Map<WebSocket, PluginClientMeta>();
  private spokeClients = new Set<WebSocket>();
  private spokeSocket: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isStopping = false;

  // Requests originated by this process (either Hub or Spoke)
  private pendingRequests = new Map<string, PendingRequest>();
  // Requests forwarded by a Spoke through this Hub, keyed by request ID
  private spokePendingRequests = new Map<string, WebSocket>();

  private status: FigmaPluginStatus = { connected: false };

  constructor(private port: number = 3055) {}

  public async start(): Promise<void> {
    this.isStopping = false;
    // Bind exclusively to loopback by default so local LAN devices cannot reach Figma Desktop.
    const host = process.env.FIGMA_BRIDGE_HOST || "127.0.0.1";
    let attempts = 0;
    const maxAttempts = 5;

    while (attempts < maxAttempts && !this.isStopping) {
      try {
        await this.bindHubServer(host);
        this.mode = "hub";
        this.startHeartbeatLoop();
        return;
      } catch (err: any) {
        attempts++;
        if (err.code === "EADDRINUSE") {
          logger.info(
            { port: this.port, attempt: attempts },
            `Port ${this.port} is already bound by a primary Bridge Hub. Connecting as a multi-client Spoke...`
          );
          try {
            await this.connectAsSpoke();
            this.mode = "spoke";
            return;
          } catch (spokeErr: any) {
            if (attempts < maxAttempts) {
              logger.warn(
                { port: this.port, attempt: attempts, err: spokeErr.message },
                `Could not connect as Spoke yet. Retrying in 1.5s...`
              );
              await new Promise((r) => setTimeout(r, 1500));
            } else {
              logger.error({ err: spokeErr, attempts }, "Failed to start Figma Bridge as Hub or Spoke");
              throw spokeErr;
            }
          }
        } else {
          logger.error({ err, attempts }, "Failed to start Figma Bridge WebSocket server");
          throw err;
        }
      }
    }
  }

  private verifyUpgradeRequest(info: { origin?: string; req: IncomingMessage }): boolean {
    const { origin, req } = info;

    // 1. Cross-Site WebSocket Hijacking (CSWH) guard:
    // Allow no-Origin (Node Spoke clients) or Figma origins; reject arbitrary browser tabs.
    if (origin && !ALLOWED_WS_ORIGINS.has(origin)) {
      logger.warn({ origin }, "Rejected WebSocket connection from untrusted origin");
      return false;
    }

    // 2. Optional shared-secret token check when FIGMA_BRIDGE_SECRET is configured
    const requiredSecret = process.env.FIGMA_BRIDGE_SECRET;
    if (requiredSecret) {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const headerToken = req.headers["x-bridge-token"];
      const provided =
        (typeof headerToken === "string" ? headerToken : undefined) ||
        reqUrl.searchParams.get("token") ||
        "";

      if (!safeTokenEquals(provided, requiredSecret)) {
        logger.warn("Rejected WebSocket connection due to missing or invalid FIGMA_BRIDGE_SECRET");
        return false;
      }
    }

    return true;
  }

  private bindHubServer(host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        const wss = new WebSocketServer({
          port: this.port,
          host,
          verifyClient: (info: { origin?: string; req: IncomingMessage }) => this.verifyUpgradeRequest(info),
        });

        const onStartupError = (err: any) => {
          wss.removeListener("listening", onListening);
          reject(err);
        };

        const onListening = () => {
          wss.removeListener("error", onStartupError);
          this.wss = wss;
          logger.info({ port: this.port, host }, "Figma Bridge WebSocket Hub listening");

          wss.on("connection", (ws, req) => this.handleHubConnection(ws, req));
          wss.on("error", (err) => {
            logger.error({ err }, "WebSocket Hub server error");
          });

          resolve();
        };

        wss.once("error", onStartupError);
        wss.once("listening", onListening);
      } catch (err) {
        reject(err);
      }
    });
  }

  private handleHubConnection(ws: WebSocket, req: IncomingMessage) {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const role = reqUrl.searchParams.get("role");

    if (role === "mcp-client") {
      this.registerSpokeClient(ws);
      return;
    }

    this.registerPluginClient(ws);
  }

  private registerSpokeClient(ws: WebSocket) {
    (ws as any).isAlive = true;
    this.spokeClients.add(ws);
    logger.info({ totalSpokes: this.spokeClients.size }, "Secondary MCP client (Spoke) connected to Bridge Hub");

    try {
      ws.send(JSON.stringify({ type: "status_update", payload: this.getStatus() }));
    } catch {}

    ws.on("pong", () => {
      (ws as any).isAlive = true;
    });

    ws.on("message", (raw) => {
      (ws as any).isAlive = true;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "bridge_pong") return;
        this.handleSpokeMessage(ws, msg);
      } catch (err) {
        logger.error({ err }, "Failed to parse message from Spoke MCP client");
      }
    });

    ws.on("close", () => {
      this.spokeClients.delete(ws);
      for (const [reqId, owner] of this.spokePendingRequests.entries()) {
        if (owner === ws) {
          this.spokePendingRequests.delete(reqId);
        }
      }
      logger.info({ totalSpokes: this.spokeClients.size }, "Secondary MCP client (Spoke) disconnected");
    });

    ws.on("error", (err) => {
      logger.error({ err }, "Spoke WebSocket client error");
    });
  }

  private registerPluginClient(ws: WebSocket) {
    (ws as any).isAlive = true;
    const meta: PluginClientMeta = {
      clientId: randomUUID().slice(0, 8),
      queue: Promise.resolve(),
    };
    this.pluginClients.set(ws, meta);
    this.activePluginClient = ws;
    this.syncHubStatus();
    logger.info({ clientId: meta.clientId }, "Figma Companion Plugin connected over WebSocket");
    this.broadcastStatusToSpokes();

    ws.on("pong", () => {
      (ws as any).isAlive = true;
    });

    ws.on("message", (raw) => {
      (ws as any).isAlive = true;
      try {
        const msg = JSON.parse(raw.toString());
        this.handleIncomingPluginMessage(ws, msg);
      } catch (err) {
        logger.error({ err }, "Failed to parse message from Figma plugin");
      }
    });

    ws.on("close", (code, reason) => {
      const closedMeta = this.pluginClients.get(ws);
      this.pluginClients.delete(ws);
      logger.warn(
        { clientId: closedMeta?.clientId, code, reason: reason.toString() },
        "Figma plugin WebSocket disconnected"
      );

      if (this.activePluginClient === ws) {
        const remaining = Array.from(this.pluginClients.keys()).find((c) => c.readyState === WebSocket.OPEN);
        this.activePluginClient = remaining || null;
        if (remaining) {
          logger.info(
            { clientId: this.pluginClients.get(remaining)?.clientId },
            "Flipped activePluginClient to remaining open plugin connection"
          );
        }
      }
      this.syncHubStatus();
      this.broadcastStatusToSpokes();
    });

    ws.on("error", (err) => {
      logger.error({ err }, "Figma plugin WebSocket client error");
    });
  }

  private syncHubStatus() {
    const activeMeta = this.activePluginClient ? this.pluginClients.get(this.activePluginClient) : undefined;
    const isOpen =
      this.activePluginClient !== null && this.activePluginClient.readyState === WebSocket.OPEN;

    const clients: ConnectedFigmaClientInfo[] = [];
    for (const [sock, meta] of this.pluginClients.entries()) {
      if (sock.readyState === WebSocket.OPEN) {
        clients.push({
          clientId: meta.clientId,
          fileName: meta.fileName,
          currentPage: meta.currentPage,
          editorType: meta.editorType,
          active: sock === this.activePluginClient,
        });
      }
    }

    this.status = isOpen
      ? {
          connected: true,
          mode: this.mode,
          fileName: activeMeta?.fileName,
          currentPage: activeMeta?.currentPage,
          editorType: activeMeta?.editorType,
          activeClientId: activeMeta?.clientId,
          clients,
        }
      : {
          connected: false,
          mode: this.mode,
          clients: [],
        };
  }

  private resolveTargetPlugin(targetClientId?: string): { ws: WebSocket; meta: PluginClientMeta } | null {
    if (targetClientId) {
      for (const [ws, meta] of this.pluginClients.entries()) {
        if (meta.clientId === targetClientId && ws.readyState === WebSocket.OPEN) {
          return { ws, meta };
        }
      }
      return null;
    }

    if (this.activePluginClient && this.activePluginClient.readyState === WebSocket.OPEN) {
      const meta = this.pluginClients.get(this.activePluginClient);
      if (meta) return { ws: this.activePluginClient, meta };
    }
    return null;
  }

  private enqueuePluginSend(ws: WebSocket, meta: PluginClientMeta, payload: string): Promise<void> {
    const run = meta.queue.then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (ws.readyState !== WebSocket.OPEN) {
            reject(new Error("Target Figma plugin WebSocket is no longer open."));
            return;
          }
          try {
            ws.send(payload);
            resolve();
          } catch (err) {
            reject(err);
          }
        })
    );
    // Keep queue alive even if a single send fails
    meta.queue = run.catch(() => {});
    return run;
  }

  private handleSpokeMessage(spokeWs: WebSocket, msg: any) {
    if (!msg.id || !msg.action) return;

    // Hub-level control action to switch active Figma tab
    if (msg.action === "__select_figma_client") {
      const ok = this.selectActiveClientLocal(msg.params?.clientId);
      try {
        spokeWs.send(
          JSON.stringify({
            id: msg.id,
            success: ok,
            data: ok ? this.getStatus() : undefined,
            error: ok ? undefined : `No connected Figma client found with id '${msg.params?.clientId}'`,
          })
        );
      } catch {}
      return;
    }

    const target = this.resolveTargetPlugin(msg.targetClientId);
    if (!target) {
      try {
        spokeWs.send(
          JSON.stringify({
            id: msg.id,
            success: false,
            error: msg.targetClientId
              ? `Figma client '${msg.targetClientId}' is not connected.`
              : "Figma Companion Plugin is not connected. Please open Figma and run the 'Figma MCP Bridge' plugin to execute canvas actions.",
          })
        );
      } catch {}
      return;
    }

    this.spokePendingRequests.set(msg.id, spokeWs);
    this.enqueuePluginSend(target.ws, target.meta, JSON.stringify(msg)).catch((err: any) => {
      this.spokePendingRequests.delete(msg.id);
      try {
        spokeWs.send(
          JSON.stringify({
            id: msg.id,
            success: false,
            error: err?.message || "Failed to forward command to Figma plugin",
          })
        );
      } catch {}
    });
  }

  private selectActiveClientLocal(clientId?: string): boolean {
    if (!clientId) return false;
    for (const [ws, meta] of this.pluginClients.entries()) {
      if (meta.clientId === clientId && ws.readyState === WebSocket.OPEN) {
        this.activePluginClient = ws;
        this.syncHubStatus();
        this.broadcastStatusToSpokes();
        return true;
      }
    }
    return false;
  }

  private connectAsSpoke(): Promise<void> {
    return new Promise((resolve, reject) => {
      const targetPort = this.port;
      const secret = process.env.FIGMA_BRIDGE_SECRET;
      const ws = new WebSocket(`ws://127.0.0.1:${targetPort}/?role=mcp-client`, {
        headers: secret ? { "x-bridge-token": secret } : undefined,
      });
      let settled = false;

      const onOpen = () => {
        settled = true;
        this.spokeSocket = ws;
        logger.info({ port: targetPort }, "Connected as Spoke MCP client to primary Bridge Hub");
        resolve();
      };

      const onError = (err: any) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          logger.error({ err }, "Spoke socket error");
        }
      };

      ws.once("open", onOpen);
      ws.on("error", onError);

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "bridge_ping") {
            try {
              ws.send(JSON.stringify({ type: "bridge_pong", timestamp: Date.now() }));
            } catch {}
            return;
          }
          if (msg.type === "status_update" || msg.type === "plugin_handshake") {
            this.status = {
              connected: Boolean(msg.payload?.connected),
              mode: "spoke",
              fileName: msg.payload?.fileName,
              currentPage: msg.payload?.currentPage,
              editorType: msg.payload?.editorType,
              activeClientId: msg.payload?.activeClientId,
              clients: msg.payload?.clients,
            };
            return;
          }
          if (msg.id && this.pendingRequests.has(msg.id)) {
            this.resolvePendingRequest(msg.id, msg as BridgeResponse);
          }
        } catch (err) {
          logger.error({ err }, "Failed to parse message from Bridge Hub");
        }
      });

      ws.on("close", () => {
        if (this.spokeSocket === ws) {
          this.spokeSocket = null;
        }
        this.status = { connected: false, mode: "spoke", clients: [] };

        for (const [id, pending] of this.pendingRequests.entries()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("Bridge Hub disconnected during command execution. Attempting failover..."));
          this.pendingRequests.delete(id);
        }

        if (!this.isStopping && settled) {
          this.scheduleFailoverReconnect();
        }
      });
    });
  }

  private scheduleFailoverReconnect() {
    if (this.reconnectTimer || this.isStopping) return;
    const delayMs = 250 + Math.floor(Math.random() * 400);
    logger.warn({ delayMs }, "Bridge Hub closed; attempting automatic Hub promotion or reconnect...");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.start().catch((err) => {
        logger.error({ err }, "Failover reconnect failed; retrying in 2s");
        if (!this.isStopping) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.start().catch(() => {});
          }, 2000);
        }
      });
    }, delayMs);
  }

  private broadcastStatusToSpokes() {
    const payload = JSON.stringify({ type: "status_update", payload: this.getStatus() });
    for (const spoke of this.spokeClients) {
      if (spoke.readyState === WebSocket.OPEN) {
        try {
          spoke.send(payload);
        } catch {}
      }
    }
  }

  private startHeartbeatLoop() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);

    this.heartbeatTimer = setInterval(() => {
      if (!this.wss) return;

      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.ping();
          } catch {}
          try {
            client.send(JSON.stringify({ type: "bridge_ping", timestamp: Date.now() }));
          } catch {}
        }
      }

      if (this.activePluginClient && this.activePluginClient.readyState !== WebSocket.OPEN) {
        this.pluginClients.delete(this.activePluginClient);
        const candidate = Array.from(this.pluginClients.keys()).find((c) => c.readyState === WebSocket.OPEN);
        this.activePluginClient = candidate || null;
        this.syncHubStatus();
        this.broadcastStatusToSpokes();
      }
    }, 4000);
  }

  private handleIncomingPluginMessage(ws: WebSocket, msg: any) {
    if (msg.type === "plugin_heartbeat") {
      try {
        ws.send(JSON.stringify({ type: "bridge_pong", timestamp: Date.now() }));
      } catch {}
      return;
    }

    if (msg.type === "bridge_pong") {
      (ws as any).isAlive = true;
      return;
    }

    if (msg.type === "plugin_handshake" || msg.type === "status_update") {
      const meta = this.pluginClients.get(ws);
      if (meta) {
        meta.fileName = msg.payload?.fileName;
        meta.currentPage = msg.payload?.currentPage;
        meta.editorType = msg.payload?.editorType || meta.editorType;
      }
      this.syncHubStatus();
      logger.info(
        {
          clientId: meta?.clientId,
          fileName: meta?.fileName,
          currentPage: meta?.currentPage,
          editorType: meta?.editorType,
        },
        "Figma document context synchronized"
      );
      this.broadcastStatusToSpokes();
      return;
    }

    if (msg.id) {
      if (this.spokePendingRequests.has(msg.id)) {
        const spokeWs = this.spokePendingRequests.get(msg.id)!;
        this.spokePendingRequests.delete(msg.id);
        if (spokeWs.readyState === WebSocket.OPEN) {
          try {
            spokeWs.send(JSON.stringify(msg));
          } catch (err) {
            logger.error({ requestId: msg.id, err }, "Failed to relay response to Spoke client");
          }
        }
        return;
      }

      if (this.pendingRequests.has(msg.id)) {
        this.resolvePendingRequest(msg.id, msg as BridgeResponse);
      }
    }
  }

  private resolvePendingRequest(id: string, response: BridgeResponse) {
    const pending = this.pendingRequests.get(id);
    if (!pending) return;

    const { resolve, reject, timer, startTime, action } = pending;
    clearTimeout(timer);
    this.pendingRequests.delete(id);

    const durationMs = Date.now() - startTime;
    if (response.success) {
      logger.debug({ action, requestId: id, durationMs }, "Bridge command completed successfully");
      resolve(response.data);
    } else {
      logger.warn({ action, requestId: id, durationMs, error: response.error }, "Bridge command failed in Figma plugin");
      reject(new Error(response.error || "Unknown error from Figma plugin"));
    }
  }

  private isPluginConnected(): boolean {
    return this.activePluginClient !== null && this.activePluginClient.readyState === WebSocket.OPEN;
  }

  public isConnected(): boolean {
    if (this.mode === "spoke") {
      return this.status.connected && this.spokeSocket !== null && this.spokeSocket.readyState === WebSocket.OPEN;
    }
    return this.isPluginConnected();
  }

  public getStatus(): FigmaPluginStatus {
    if (this.mode === "hub") {
      this.syncHubStatus();
    }
    return { ...this.status, mode: this.mode, connected: this.isConnected() };
  }

  public async selectActiveClient(clientId: string): Promise<FigmaPluginStatus> {
    if (this.mode === "hub") {
      const ok = this.selectActiveClientLocal(clientId);
      if (!ok) {
        throw new Error(`No connected Figma client found with id '${clientId}'.`);
      }
      return this.getStatus();
    }
    return this.sendCommand<FigmaPluginStatus>("__select_figma_client", { clientId });
  }

  public async sendCommand<T = any>(
    action: string,
    params: Record<string, any> = {},
    timeoutMs: number = 30000,
    targetClientId?: string
  ): Promise<T> {
    if (action !== "__select_figma_client" && !this.isConnected()) {
      throw new Error(
        "Figma Companion Plugin is not connected. Please open Figma and run the 'Figma MCP Bridge' plugin to execute canvas actions."
      );
    }

    const id = randomUUID();
    const request: BridgeRequest = { id, action, params, targetClientId };
    const startTime = Date.now();

    if (MUTATING_ACTIONS.has(action)) {
      logAudit(action, {
        requestId: id,
        mode: this.mode,
        file: this.status.fileName,
        page: this.status.currentPage,
        targetClientId,
      });
    }

    if (this.mode === "spoke") {
      const sock = this.spokeSocket;
      if (!sock || sock.readyState !== WebSocket.OPEN) {
        throw new Error("Figma Bridge Spoke WebSocket is not open.");
      }

      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.pendingRequests.has(id)) {
            this.pendingRequests.delete(id);
            logger.error({ action, requestId: id, timeoutMs }, "Bridge command timed out");
            reject(new Error(`Command '${action}' timed out after ${timeoutMs}ms waiting for Figma plugin response.`));
          }
        }, timeoutMs);

        this.pendingRequests.set(id, { resolve, reject, timer, startTime, action });

        try {
          sock.send(JSON.stringify(request));
        } catch (err) {
          clearTimeout(timer);
          this.pendingRequests.delete(id);
          logger.error({ action, requestId: id, err }, "Failed to dispatch command over Spoke WebSocket");
          reject(err as Error);
        }
      });
    }

    const target = this.resolveTargetPlugin(targetClientId);
    if (!target) {
      throw new Error(
        targetClientId
          ? `Figma client '${targetClientId}' is not connected.`
          : "Figma Companion Plugin is not connected."
      );
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          logger.error({ action, requestId: id, timeoutMs }, "Bridge command timed out");
          reject(new Error(`Command '${action}' timed out after ${timeoutMs}ms waiting for Figma plugin response.`));
        }
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timer, startTime, action });

      this.enqueuePluginSend(target.ws, target.meta, JSON.stringify(request)).catch((err) => {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        logger.error({ action, requestId: id, err }, "Failed to dispatch command over Hub WebSocket");
        reject(err as Error);
      });
    });
  }

  public stop(): Promise<void> {
    this.isStopping = true;
    this.mode = "stopped";
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.spokeSocket) {
      try {
        this.spokeSocket.close();
      } catch {}
      this.spokeSocket = null;
    }
    return new Promise((resolve) => {
      if (this.wss) {
        for (const client of this.wss.clients) {
          try {
            client.terminate();
          } catch {}
        }
        this.wss.close(() => resolve());
      } else {
        resolve();
      }
    });
  }
}

export const bridge = new FigmaBridge(
  process.env.FIGMA_BRIDGE_PORT ? parseInt(process.env.FIGMA_BRIDGE_PORT, 10) : 3055
);
