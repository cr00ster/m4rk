// ws.mjs — zero-dependency RFC 6455 WebSocket room relay for real-time board
// collaboration on the m4rk bridge (/api/ws?board=<id>).
// Identifies teammates automatically from Cloudflare Access's
// `Cf-Access-Authenticated-User-Email` header when behind Cloudflare Tunnel.
import crypto from "node:crypto";
import { isValidId } from "./scene.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_ROOM_PEERS = 24;

const PALETTE = [
  "#2ac7b6",
  "#f59e0b",
  "#60a5fa",
  "#f472b6",
  "#a78bfa",
  "#34d399",
  "#fb7185",
  "#38bdf8",
];

function nameFromEmail(email) {
  if (!email || typeof email !== "string") return "";
  const local = email.split("@")[0] || "";
  return local
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function identityFromHeaders(headers = {}) {
  const rawEmail = headers["cf-access-authenticated-user-email"];
  const email = typeof rawEmail === "string" ? rawEmail.trim() : "";
  return {
    email: email || null,
    name: nameFromEmail(email) || null,
  };
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ""), "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function sendText(socket, text) {
  if (socket.destroyed || !socket.writable) return false;
  try {
    socket.write(encodeFrame(0x1, text));
    return true;
  } catch {
    return false;
  }
}

function sendControl(socket, opcode, payload = Buffer.alloc(0)) {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeFrame(opcode, payload));
  } catch {
    /* ignore */
  }
}

/**
 * Attach WebSocket collaboration rooms to an existing Node http.Server.
 * Handles `GET /api/ws?board=<id>&name=<optional>`.
 */
export function attachCollabWs(server, allowRequest) {
  const rooms = new Map(); // boardId -> Set<peer>
  let colorSeq = 0;

  const leave = (peer) => {
    if (peer.closed) return;
    peer.closed = true;
    clearInterval(peer.pingTimer);
    const room = rooms.get(peer.boardId);
    if (!room) return;
    room.delete(peer);
    if (!room.size) {
      rooms.delete(peer.boardId);
    } else {
      const bye = JSON.stringify({ type: "bye", clientId: peer.id });
      for (const other of room) sendText(other.socket, bye);
    }
  };

  server.on("upgrade", (req, socket, head) => {
    if (allowRequest && !allowRequest(req)) return socket.destroy();
    let parsed;
    try {
      parsed = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      socket.destroy();
      return;
    }
    if (parsed.pathname !== "/api/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const boardId = parsed.searchParams.get("board") || "";
    const key = req.headers["sec-websocket-key"];
    if (!isValidId(boardId) || typeof key !== "string" || !key.trim()) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let room = rooms.get(boardId);
    if (room && room.size >= MAX_ROOM_PEERS) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = crypto.createHash("sha1").update(key.trim() + WS_GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay?.(true);

    if (!room) {
      room = new Set();
      rooms.set(boardId, room);
    }

    const cf = identityFromHeaders(req.headers);
    const queryName = String(parsed.searchParams.get("name") || "").trim().slice(0, 40);
    const clientId = crypto.randomBytes(6).toString("hex");
    const color = PALETTE[colorSeq++ % PALETTE.length];
    const name = cf.name || queryName || `Guest ${clientId.slice(0, 4)}`;

    const peer = {
      id: clientId,
      boardId,
      name,
      email: cf.email,
      color,
      socket,
      closed: false,
      pingTimer: null,
    };

    // Tell the newcomer their assigned id/color and who is already in the room
    const existingPeers = [...room].map((p) => ({
      clientId: p.id,
      name: p.name,
      color: p.color,
    }));
    room.add(peer);
    sendText(
      socket,
      JSON.stringify({
        type: "welcome",
        clientId: peer.id,
        name: peer.name,
        color: peer.color,
        peers: existingPeers,
      }),
    );

    // Announce to everyone else (and ask them for a fresh state snapshot)
    const hello = JSON.stringify({
      type: "hello",
      clientId: peer.id,
      name: peer.name,
      color: peer.color,
    });
    for (const other of room) {
      if (other !== peer) sendText(other.socket, hello);
    }

    // Keep Cloudflare Tunnel WebSockets alive across idle gaps
    peer.pingTimer = setInterval(() => sendControl(socket, 0x9), 25000);
    peer.pingTimer.unref?.();

    let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    let fragChunks = null;

    const handleText = (rawText) => {
      let msg;
      try {
        msg = JSON.parse(rawText);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "rename" && typeof msg.name === "string" && !peer.email) {
        const nextName = msg.name.trim().slice(0, 40);
        if (nextName) {
          peer.name = nextName;
          const update = JSON.stringify({
            type: "hello",
            clientId: peer.id,
            name: peer.name,
            color: peer.color,
          });
          for (const other of room) {
            if (other !== peer) sendText(other.socket, update);
          }
        }
        return;
      }
      if (msg.type === "sync" || msg.type === "pointer" || msg.type === "snapshot") {
        const envelope = JSON.stringify({
          ...msg,
          clientId: peer.id,
          name: peer.name,
          color: peer.color,
        });
        for (const other of room) {
          if (other !== peer) sendText(other.socket, envelope);
        }
      }
    };

    const drain = () => {
      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;

        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          const big = buffer.readBigUInt64BE(2);
          if (big > BigInt(MAX_FRAME_BYTES)) {
            sendControl(socket, 0x8);
            socket.destroy();
            return;
          }
          len = Number(big);
          offset = 10;
        }

        if (len > MAX_FRAME_BYTES) {
          sendControl(socket, 0x8);
          socket.destroy();
          return;
        }

        const total = offset + (masked ? 4 : 0) + len;
        if (buffer.length < total) return;

        let payload = buffer.subarray(offset + (masked ? 4 : 0), total);
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i += 1) unmasked[i] = payload[i] ^ mask[i & 3];
          payload = unmasked;
        }
        buffer = buffer.subarray(total);

        if (opcode === 0x8) {
          sendControl(socket, 0x8);
          socket.end();
          leave(peer);
          return;
        }
        if (opcode === 0x9) {
          sendControl(socket, 0xa, payload);
          continue;
        }
        if (opcode === 0xa) continue; // pong

        if (opcode === 0x1 || opcode === 0x0) {
          if (opcode === 0x1) fragChunks = [payload];
          else if (fragChunks) fragChunks.push(payload);
          if (fin && fragChunks) {
            const full = Buffer.concat(fragChunks).toString("utf8");
            fragChunks = null;
            handleText(full);
          }
        }
      }
    };

    if (buffer.length) drain();
    socket.on("data", (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      drain();
    });
    socket.on("close", () => leave(peer));
    socket.on("error", () => leave(peer));
  });

  return {
    rooms,
    closeAll() {
      for (const room of rooms.values()) {
        for (const peer of room) {
          clearInterval(peer.pingTimer);
          try {
            sendControl(peer.socket, 0x8);
            peer.socket.destroy();
          } catch {}
        }
      }
      rooms.clear();
    },
  };
}
