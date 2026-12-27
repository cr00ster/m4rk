import { isStroke, symbolOf } from "./symbols.mjs";

// A selection includes bound labels and internal connections, never the rest
// of a selected node's flow. Selecting a frame explicitly includes its members.
export function selectionElements(elements, selection = []) {
  const active = elements.filter((el) => el && !el.isDeleted && !isStroke(el));
  const ids = new Set(Array.isArray(selection) ? selection : []);
  for (const el of active) {
    if (ids.has(el.id) && el.containerId) ids.add(el.containerId);
  }
  for (const el of active) {
    if (el.frameId && ids.has(el.frameId)) ids.add(el.id);
    if (el.type === "arrow" && ids.has(el.id)) {
      for (const end of [el.startBinding, el.endBinding]) if (end?.elementId) ids.add(end.elementId);
    }
  }
  for (const el of active) {
    if (el.type === "arrow" && ids.has(el.startBinding?.elementId) && ids.has(el.endBinding?.elementId))
      ids.add(el.id);
  }
  return active.filter((el) => ids.has(el.id) || ids.has(el.containerId));
}

const compact = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 260);

export function meetingRecords(elements) {
  const records = [];
  const labels = new Map();
  for (const el of elements) {
    if (el && !el.isDeleted && el.containerId) labels.set(el.containerId, el.originalText || el.text);
  }
  for (const el of elements) {
    const kind = el?.customData?.m4rkRecord;
    if (el && !el.isDeleted && (kind === "decision" || kind === "action")) {
      const text = labels.get(el.id) || el.text;
      if (text) records.push({ id: el.id, kind, text });
    }
  }
  return records;
}

// Copy semantic values, not references to mutable editor elements or binary files.
export function sessionSnapshot(elements) {
  const active = elements.filter((el) => el && !el.isDeleted && !isStroke(el));
  const byId = new Map(active.map((el) => [el.id, el]));
  const labels = new Map(active.filter(el => el.containerId).map(el => [el.containerId, el]));
  const describe = (el) => {
    const label = labels.get(el?.id) || el;
    return compact(label?.originalText || label?.text || label?.name || el?.type || "?");
  };
  const snapshot = new Map();
  for (const el of active) {
    if (el.containerId && byId.has(el.containerId)) continue;
    const owner = byId.get(el.frameId)?.name;
    const ends = el.type === "arrow"
      ? " " + describe(byId.get(el.startBinding?.elementId)) + " → " + describe(byId.get(el.endBinding?.elementId))
      : "";
    const text = [owner, symbolOf(el), describe(el)].filter(Boolean).join(" / ") + ends;
    const geometry = [el.x, el.y, el.width, el.height, el.angle, el.strokeStyle, el.strokeColor, el.backgroundColor];
    snapshot.set(el.id, { text, geometry: geometry.join("/") });
  }
  return snapshot;
}

export function sessionChanges(before, elements) {
  const now = sessionSnapshot(elements);
  const changes = [];
  let restyled = 0;
  for (const [id, old] of before) {
    const next = now.get(id);
    if (!next) changes.push("Removed: " + old.text);
    else if (next.text !== old.text) changes.push("Changed: " + old.text + " → " + next.text);
    else if (next.geometry !== old.geometry) restyled++;
  }
  for (const [id, next] of now) {
    if (!before.has(id)) changes.push("Added: " + next.text);
  }
  if (restyled) changes.push("Moved, resized or restyled: " + restyled);
  return changes;
}
