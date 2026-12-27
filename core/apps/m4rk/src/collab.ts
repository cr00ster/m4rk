// collab.ts — unified real-time collaboration client for m4rk.
// Speaks the exact same protocol over:
//   1) Local/host bridge WebSocket:  ws(s)://<origin>/api/ws?board=<id>
//   2) E2EE Cloudflare Durable Object relay: /ws/<roomId>
import { diffElements, mergeElements, mergeFiles } from "../../../shared/merge.mjs";
import { decryptFrame, encryptFrame } from "./crypto";

export type PeerInfo = {
  clientId: string;
  name: string;
  color: string;
};

export type CollabStatus = "disconnected" | "connecting" | "connected";

export type CollabOptions = {
  url: string;
  name: string;
  key?: CryptoKey | null; // present for E2EE relay rooms
  getElements: () => readonly any[];
  getFiles: () => Record<string, any>;
  onRemoteScene: (elements: any[], files: Record<string, any>) => void;
  onRemotePointer: (
    clientId: string,
    payload: { pointer: { x: number; y: number; tool: "pointer" | "laser" }; button: "down" | "up" },
  ) => void;
  onPeersChange: (peers: PeerInfo[]) => void;
  onStatusChange?: (status: CollabStatus) => void;
};

const PEER_COLORS = [
  "#2ac7b6",
  "#f59e0b",
  "#60a5fa",
  "#f472b6",
  "#a78bfa",
  "#34d399",
  "#fb7185",
  "#38bdf8",
];

function randomId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export class CollabClient {
  private opts: CollabOptions;
  private ws: WebSocket | null = null;
  private closed = false;
  private retryMs = 1000;
  private retryTimer: number | null = null;
  private syncTimer: number | null = null;
  private lastPointerAt = 0;
  private pointerDown = false;
  private sentVersions = new Map<string, string>();
  private peers = new Map<string, PeerInfo>();
  private selfId = randomId();
  private selfColor = PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
  private applyingRemote = false;

  constructor(opts: CollabOptions) {
    this.opts = opts;
    this.connect();
  }

  get hasPeers() {
    return this.peers.size > 0;
  }

  get isApplyingRemote() {
    return this.applyingRemote;
  }

  private emitPeers() {
    this.opts.onPeersChange([...this.peers.values()]);
  }

  private async send(msg: Record<string, any>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      const payload = {
        ...msg,
        clientId: this.selfId,
        name: this.opts.name,
        color: this.selfColor,
      };
      const frame = this.opts.key
        ? await encryptFrame(this.opts.key, payload)
        : JSON.stringify(payload);
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(frame);
      }
    } catch {
      /* socket closing */
    }
  }

  private connect() {
    if (this.closed) return;
    this.opts.onStatusChange?.("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.opts.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      this.retryMs = 1000;
      this.opts.onStatusChange?.("connected");
      // For E2EE relay rooms, announce presence explicitly inside ciphertext.
      if (this.opts.key) {
        void this.send({ type: "hello" });
        this.sendSnapshot();
      }
    };

    ws.onmessage = async (event) => {
      if (this.closed || this.ws !== ws || typeof event.data !== "string") return;
      let msg: any = null;
      if (this.opts.key) {
        msg = await decryptFrame(this.opts.key, event.data);
      } else {
        try {
          msg = JSON.parse(event.data);
        } catch {
          msg = null;
        }
      }
      if (this.closed || this.ws !== ws || !msg || typeof msg !== "object") return;
      if (msg.clientId && msg.clientId === this.selfId) return;
      this.handleMessage(msg);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.peers.clear();
      this.emitPeers();
      this.opts.onStatusChange?.("disconnected");
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  }

  private scheduleReconnect() {
    if (this.closed) return;
    if (this.retryTimer) window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(12000, Math.round(this.retryMs * 1.6));
  }

  private handleMessage(msg: any) {
    switch (msg.type) {
      case "welcome": {
        if (typeof msg.clientId === "string") this.selfId = msg.clientId;
        if (typeof msg.color === "string") this.selfColor = msg.color;
        if (Array.isArray(msg.peers)) {
          for (const p of msg.peers) {
            if (p?.clientId && p.clientId !== this.selfId) {
              this.peers.set(p.clientId, {
                clientId: p.clientId,
                name: String(p.name || "Teammate"),
                color: String(p.color || "#2ac7b6"),
              });
            }
          }
          this.emitPeers();
        }
        return;
      }
      case "hello": {
        if (typeof msg.clientId === "string") {
          const isNew = !this.peers.has(msg.clientId);
          this.peers.set(msg.clientId, {
            clientId: msg.clientId,
            name: String(msg.name || "Teammate"),
            color: String(msg.color || "#2ac7b6"),
          });
          this.emitPeers();
          if (isNew) {
            // Reply with our identity + full scene snapshot so the newcomer catches up immediately
            if (this.opts.key) void this.send({ type: "presence" });
            this.sendSnapshot();
          }
        }
        return;
      }
      case "presence": {
        if (typeof msg.clientId === "string") {
          this.peers.set(msg.clientId, {
            clientId: msg.clientId,
            name: String(msg.name || "Teammate"),
            color: String(msg.color || "#2ac7b6"),
          });
          this.emitPeers();
        }
        return;
      }
      case "bye": {
        if (typeof msg.clientId === "string" && this.peers.delete(msg.clientId)) {
          this.emitPeers();
        }
        return;
      }
      case "pointer": {
        if (typeof msg.clientId === "string" && msg.pointer) {
          if (!this.peers.has(msg.clientId)) {
            this.peers.set(msg.clientId, {
              clientId: msg.clientId,
              name: String(msg.name || "Teammate"),
              color: String(msg.color || "#2ac7b6"),
            });
            this.emitPeers();
          }
          this.opts.onRemotePointer(msg.clientId, {
            pointer: {
              x: Number(msg.pointer.x) || 0,
              y: Number(msg.pointer.y) || 0,
              tool: msg.pointer.tool === "laser" ? "laser" : "pointer",
            },
            button: msg.button === "down" ? "down" : "up",
          });
        }
        return;
      }
      case "sync":
      case "snapshot": {
        const incomingEls = Array.isArray(msg.elements) ? msg.elements : [];
        const incomingFiles =
          msg.files && typeof msg.files === "object" ? msg.files : {};
        if (!incomingEls.length && !Object.keys(incomingFiles).length) return;
        const currentEls = this.opts.getElements();
        const currentFiles = this.opts.getFiles();
        const mergedEls = mergeElements(currentEls, incomingEls);
        const mergedFiles = mergeFiles(currentFiles, incomingFiles);
        if (mergedEls === currentEls && mergedFiles === currentFiles) return;
        // Record incoming versions so we don't echo them right back
        for (const el of mergedEls) {
          if (el?.id) {
            this.sentVersions.set(
              el.id,
              `${el.version ?? 0}:${el.versionNonce ?? 0}:${el.isDeleted ? 1 : 0}`,
            );
          }
        }
        this.applyingRemote = true;
        try {
          this.opts.onRemoteScene(mergedEls, mergedFiles);
        } finally {
          window.setTimeout(() => {
            this.applyingRemote = false;
          }, 0);
        }
        return;
      }
    }
  }

  /** Broadcast full scene (including tombstones + files) when a peer joins. */
  sendSnapshot() {
    const elements = [...this.opts.getElements()];
    const files = this.opts.getFiles();
    if (!elements.length && !Object.keys(files).length) return;
    for (const el of elements) {
      if (el?.id) {
        this.sentVersions.set(
          el.id,
          `${el.version ?? 0}:${el.versionNonce ?? 0}:${el.isDeleted ? 1 : 0}`,
        );
      }
    }
    void this.send({ type: "snapshot", elements, files });
  }

  /** Throttled diff broadcast on local canvas edits (~60 ms). */
  notifyLocalChange() {
    if (this.closed || this.applyingRemote || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (this.syncTimer) return;
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      if (this.closed || this.applyingRemote) return;
      const all = this.opts.getElements();
      const changed = diffElements(all, this.sentVersions);
      if (!changed.length) return;
      const files = this.opts.getFiles();
      const neededFiles: Record<string, any> = {};
      for (const el of changed) {
        if (el.type === "image" && el.fileId && files[el.fileId]) {
          neededFiles[el.fileId] = files[el.fileId];
        }
      }
      void this.send({
        type: "sync",
        elements: changed,
        ...(Object.keys(neededFiles).length ? { files: neededFiles } : {}),
      });
    }, 60);
  }

  /** Throttled cursor broadcast (~30 Hz). */
  sendPointer(payload: { pointer: { x: number; y: number; tool?: "pointer" | "laser" }; button: "down" | "up" }) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN || !this.peers.size) {
      return;
    }
    const now = performance.now();
    // A quick laser release must end the trail even inside the throttle window.
    const down = payload.button === "down";
    if (now - this.lastPointerAt < 33 && !down && !this.pointerDown) return;
    this.pointerDown = down;
    this.lastPointerAt = now;
    void this.send({ type: "pointer", pointer: payload.pointer, button: payload.button });
  }

  close() {
    this.closed = true;
    if (this.retryTimer) window.clearTimeout(this.retryTimer);
    if (this.syncTimer) window.clearTimeout(this.syncTimer);
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.opts.key) {
      void this.send({ type: "bye" });
    }
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    this.peers.clear();
    this.emitPeers();
  }
}
