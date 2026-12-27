// m4rk E2EE WebSocket room relay (Cloudflare Workers + Durable Objects).
// Relays opaque AES-GCM-256 ciphertext frames between teammates invited to a
// single board. Room keys live only in URL #fragments and never reach this worker.
import { DurableObject } from "cloudflare:workers";

export interface Env {
  ROOMS: DurableObjectNamespace<RoomRelay>;
}

const ROOM_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_PEERS = 24;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;

export class RoomRelay extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade\n", { status: 426 });
    }
    const current = this.ctx.getWebSockets();
    if (current.length >= MAX_PEERS) {
      return new Response("Room full\n", { status: 503 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    if (message.length > MAX_FRAME_BYTES) {
      ws.close(1009, "message too large");
      return;
    }
    // Validate envelope shape without ever inspecting plaintext (e:1 = encrypted)
    let parsed: { e?: number; iv?: string; ct?: string } | null = null;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (!parsed || parsed.e !== 1 || typeof parsed.iv !== "string" || typeof parsed.ct !== "string") {
      return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try {
        peer.send(message);
      } catch {
        /* dead socket cleaned up by runtime */
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } catch {
      /* ignore */
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "m4rk-relay", e2ee: true });
    }
    const match = /^\/ws\/([A-Za-z0-9_-]{8,64})$/.exec(url.pathname);
    if (!match || !ROOM_RE.test(match[1])) {
      return new Response("Not found\n", { status: 404 });
    }
    const id = env.ROOMS.idFromName(match[1]);
    return env.ROOMS.get(id).fetch(request);
  },
};
