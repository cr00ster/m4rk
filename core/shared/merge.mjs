// merge.mjs — deterministic Excalidraw element-level merge shared by the
// browser collab client and the Node bridge. Uses Excalidraw's built-in
// (version, versionNonce) Lamport-style tie-breaking so two peers (or a human
// and an agent) can edit simultaneously without clobbering each other.

function isNewer(candidate, current) {
  const cv = Number(candidate?.version) || 0;
  const ev = Number(current?.version) || 0;
  if (cv !== ev) return cv > ev;
  // Excalidraw's deterministic tie-break: lower versionNonce wins (matches upstream reconcile)
  const cn = Number(candidate?.versionNonce) || 0;
  const en = Number(current?.versionNonce) || 0;
  if (cn !== en) return cn < en;
  return (Number(candidate?.updated) || 0) > (Number(current?.updated) || 0);
}

/**
 * Merge incoming elements into local elements without losing concurrent edits
 * or resurrecting deleted tombstones (isDeleted: true carries a higher version).
 */
export function mergeElements(local, remote) {
  const localArr = Array.isArray(local) ? local : [];
  const remoteArr = Array.isArray(remote) ? remote : [];
  if (!remoteArr.length) return localArr;
  if (!localArr.length) return [...remoteArr];

  const byId = new Map();
  const order = [];
  for (const el of localArr) {
    if (!el || !el.id) continue;
    byId.set(el.id, el);
    order.push(el.id);
  }

  let changed = false;
  for (const el of remoteArr) {
    if (!el || !el.id) continue;
    const existing = byId.get(el.id);
    if (!existing) {
      byId.set(el.id, el);
      order.push(el.id);
      changed = true;
    } else if (isNewer(el, existing)) {
      byId.set(el.id, el);
      changed = true;
    }
  }

  if (!changed) return localArr;
  return order.map((id) => byId.get(id));
}

/** Merge Excalidraw binary file maps (content-addressed by fileId). */
export function mergeFiles(localFiles, remoteFiles) {
  const a = localFiles && typeof localFiles === "object" ? localFiles : {};
  const b = remoteFiles && typeof remoteFiles === "object" ? remoteFiles : {};
  const keys = Object.keys(b);
  if (!keys.length) return a;
  let changed = false;
  const out = { ...a };
  for (const id of keys) {
    if (!out[id] && b[id]) {
      out[id] = b[id];
      changed = true;
    }
  }
  return changed ? out : a;
}

/** Return only elements whose (version, versionNonce) changed since `sentMap`. */
export function diffElements(elements, sentMap) {
  const changed = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el || !el.id) continue;
    const sig = `${el.version ?? 0}:${el.versionNonce ?? 0}:${el.isDeleted ? 1 : 0}`;
    if (sentMap.get(el.id) !== sig) {
      sentMap.set(el.id, sig);
      changed.push(el);
    }
  }
  return changed;
}
