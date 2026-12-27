import { isStroke, symbolOf } from "./symbols.mjs";
import { meta } from "./graph.mjs";

const shape = (el) => ["rectangle", "diamond", "ellipse"].includes(el.type);

// A selection takes precedence over the most recently drawn diagram. Bound
// labels inherit membership from their containers. Never claim arbitrary notes.
export function partitionFlowElements(elements, selection = [], target) {
  const active = elements.filter((el) => !el.isDeleted);
  const byId = new Map(active.map((el) => [el.id, el]));
  const selected = selection
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((el) => byId.get(el.containerId) || el);
  const chosen = new Set(selected.map((el) => meta(el)?.flowId).filter(Boolean));
  const legacy = selected.filter((el) => !meta(el) && (shape(el) || el.type === "arrow"));
  const latest = active.findLast((el) => meta(el)?.role === "node");
  const flowId =
    target?.flowId ||
    (target || legacy.length ? undefined : chosen.values().next().value || meta(latest)?.flowId);
  let members;
  if (flowId) {
    members = active.filter((el) => meta(el)?.flowId === flowId);
  } else {
    // For untagged diagrams follow native arrow bindings from the selection.
    // With no selection use the last connected component.
    const arrows = active.filter(
      (el) =>
        !meta(el) &&
        el.type === "arrow" &&
        shape(byId.get(el.startBinding?.elementId) || {}) &&
        shape(byId.get(el.endBinding?.elementId) || {})
    );
    const seed = arrows.at(-1) || active.findLast((el) => shape(el) && !meta(el));
    const ids = new Set(target?.ids || (legacy.length ? legacy : [seed].filter(Boolean)).map((el) => el.id));
    let size;
    do {
      size = ids.size;
      for (const arrow of arrows) {
        const group = [arrow.id, arrow.startBinding.elementId, arrow.endBinding.elementId];
        if (group.some((id) => ids.has(id))) group.forEach((id) => ids.add(id));
      }
    } while (size !== ids.size);
    const groups = new Set(active.filter(el => ids.has(el.id) && symbolOf(el)).map(el => el.groupIds?.[0]).filter(Boolean));
    members = active.filter(el => !meta(el) && (
      (ids.has(el.id) && (shape(el) || arrows.includes(el))) ||
      (isStroke(el) && groups.has(el.groupIds?.[0]))
    ));
  }
  const ids = new Set(members.map((el) => el.id));
  const flow = [],
    keep = [];
  for (const el of elements) {
    const included = !el.isDeleted && (ids.has(el.id) || (el.type === "text" && ids.has(el.containerId)));
    (included ? flow : keep).push(el);
  }
  const stamp = flow
    .map((el) => [el.id, el.version, el.versionNonce].join("/"))
    .sort()
    .join("|");
  return {
    flow,
    keep,
    flowId,
    ids: [...ids],
    stamp,
    ambiguous: !target && (chosen.size > 1 || !!(chosen.size && legacy.length)),
  };
}

function identities(elements) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const counts = new Map(),
    keys = new Map();
  const nodeId = (id) => meta(byId.get(id))?.nodeId;
  for (const el of elements) {
    const data = meta(el);
    if (!data) continue;
    const key = JSON.stringify(
      data.role === "edge"
        ? ["edge", nodeId(el.startBinding?.elementId), nodeId(el.endBinding?.elementId)]
        : data.role === "symbol"
          ? ["symbol", data.host, data.order]
          : [data.role, data.nodeId || data.laneId || data.order]
    );
    const n = counts.get(key) || 0;
    counts.set(key, n + 1);
    keys.set(el.id, key + n);
  }
  for (const el of elements) if (keys.has(el.containerId)) keys.set(el.id, "text" + keys.get(el.containerId));
  return keys;
}

// Keep native ids for matching items so hand-drawn bindings still point at
// them. Deleted flow members must travel to peers as higher-version tombstones.
export function reconcileFlow(previous, next) {
  const keys = identities(previous);
  const old = new Map(previous.filter((el) => keys.has(el.id)).map((el) => [keys.get(el.id), el]));
  const nextKeys = identities(next);
  const ids = new Map(),
    matched = new Map();
  for (const el of next) {
    const prior = old.get(nextKeys.get(el.id));
    if (prior && prior.type === el.type) {
      ids.set(el.id, prior.id);
      matched.set(el.id, prior);
    }
  }
  const ref = (id) => ids.get(id) || id;
  // Preserve outer user groups while adding, replacing or removing the
  // innermost symbol group, including any newly added strokes.
  const groups = new Map(), hostGroups = new Map();
  for (const el of next) {
    if (meta(el)?.role !== "node") continue;
    const prior = matched.get(el.id);
    if (!symbolOf(prior) && !symbolOf(el)) continue;
    const outer = [...(prior?.groupIds || [])];
    if (symbolOf(prior)) outer.shift();
    if (symbolOf(el)) outer.unshift("symbol-" + ref(el.id));
    groups.set(el.id, outer);
    hostGroups.set(meta(el).nodeId, outer);
  }
  const removed = new Set(previous.map((el) => el.id));
  const result = next.map((el) => {
    const prior = matched.get(el.id);
    const out = { ...el, id: ref(el.id) };
    if (prior) {
      out.version = Math.max(prior.version, el.version) + 1;
      out.seed = prior.seed;
      out.index = prior.index;
      out.groupIds = prior.groupIds;
      out.link = prior.link;
      out.locked = prior.locked;
      out.customData = { ...prior.customData, ...el.customData };
    }
    const group = isStroke(el) ? hostGroups.get(meta(el)?.host) : groups.get(el.containerId || el.id);
    if (group) out.groupIds = group;
    if (el.frameId) out.frameId = ref(el.frameId);
    if (el.containerId) out.containerId = ref(el.containerId);
    for (const field of ["startBinding", "endBinding"]) {
      if (el[field]) out[field] = { ...el[field], elementId: ref(el[field].elementId) };
    }
    const bindings = (el.boundElements || []).map((b) => ({ ...b, id: ref(b.id) }));
    for (const binding of prior?.boundElements || []) if (!removed.has(binding.id)) bindings.push(binding);
    out.boundElements = bindings.length ? bindings : null;
    return out;
  });
  const reused = new Set(ids.values());
  for (const el of previous)
    if (!reused.has(el.id)) {
      result.push({ ...el, isDeleted: true, version: el.version + 1, updated: Date.now() });
    }
  return result;
}
