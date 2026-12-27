// crypto.ts — zero-knowledge AES-GCM-256 framing for E2EE peer relay rooms.
// Room keys live ONLY in the URL #fragment and are never sent to Cloudflare.

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomRoomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function generateRoomKey(): Promise<{ key: CryptoKey; keyString: string }> {
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
  return { key, keyString: toBase64Url(raw) };
}

export async function importRoomKey(keyString: string): Promise<CryptoKey> {
  const raw = fromBase64Url(keyString.trim());
  if (raw.byteLength !== 32) throw new Error("invalid invite key");
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptFrame(key: CryptoKey, payload: unknown): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded));
  return JSON.stringify({ e: 1, iv: toBase64Url(iv), ct: toBase64Url(ct) });
}

export async function decryptFrame(key: CryptoKey, raw: string): Promise<any | null> {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.e !== 1 || typeof parsed.iv !== "string" || typeof parsed.ct !== "string") {
      return null;
    }
    const iv = fromBase64Url(parsed.iv);
    const ct = fromBase64Url(parsed.ct);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ct as BufferSource,
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null;
  }
}

export type ParsedInvite = { roomId: string; keyString: string };

/** Parse `https://.../join/<roomId>#<key>` or `m4rk-join:<roomId>#<key>`. */
export function parseInviteLink(input: string): ParsedInvite | null {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const direct = /^m4rk-join:([A-Za-z0-9_-]{8,64})#([A-Za-z0-9_-]{32,64})$/.exec(raw);
  if (direct) return { roomId: direct[1], keyString: direct[2] };
  try {
    const u = new URL(raw);
    const m = /^\/join\/([A-Za-z0-9_-]{8,64})\/?$/.exec(u.pathname);
    const keyString = u.hash.replace(/^#/, "").trim();
    if (m && /^[A-Za-z0-9_-]{32,64}$/.test(keyString)) {
      return { roomId: m[1], keyString };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function canEncrypt(): boolean {
  return typeof crypto !== "undefined" && Boolean(crypto.subtle);
}
