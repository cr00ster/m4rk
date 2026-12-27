import { validSymbol } from "./symbols.mjs";

// Only semantic fields cross the model boundary. Coordinates are a CLI feature.
const clean = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
const kinds = ["step", "system", "decision", "person", "note"];
export const ERROR_INK = "#be3434";
export const meta = (el) => el?.customData?.m4rk;

export function normalizeGraph(value, { ai = false, revise = false } = {}) {
  const lanes = [],
    nodes = [],
    edges = [];
  const owners = new Set(),
    ids = new Set();
  const fail = (message) => {
    throw new Error(message);
  };
  for (const field of ["nodes", "edges", "lanes"]) {
    if (value[field] !== undefined && !Array.isArray(value[field])) fail(field + " must be an array");
  }
  if (ai && (value.nodes?.length > 14 || value.edges?.length > 24)) fail("Use at most 14 nodes and 24 edges");
  if (revise && !Array.isArray(value.edges)) fail("Return the complete edges array");
  const subtitle = (item) => (clean(item.subtitle) ? { subtitle: clean(item.subtitle) } : {});
  for (const lane of value.lanes || []) {
    const id = clean(lane?.id),
      label = clean(lane?.label);
    if (!id || !label || owners.has(id)) fail("Give each lane a unique id and a label");
    owners.add(id);
    lanes.push({ id, label, ...subtitle(lane) });
  }
  for (const node of value.nodes || []) {
    if (!node || typeof node !== "object" || Array.isArray(node)) fail("Each node must be an object");
    const id = clean(node.id ?? "n" + (nodes.length + 1));
    const label = clean(node.label ?? node.text ?? (ai ? "" : id));
    if (!id || !label || ids.has(id)) fail("Give each node a unique id and a label");
    const lane = clean(node.lane);
    if ((lane || owners.size) && !owners.has(lane))
      fail("Every node must reference a declared lane when lanes are used");
    const item = { id, label, ...subtitle(node) };
    if (lane) item.lane = lane;
    if (kinds.includes(node.kind)) item.kind = node.kind;
    if (node.symbol && node.symbol !== "none") {
      if (!ai && !validSymbol(node.symbol)) fail("Unknown infrastructure symbol");
      if (validSymbol(node.symbol) && (!item.kind || item.kind === "system")) {
        item.kind = "system";
        item.symbol = node.symbol;
      }
    }
    if (!ai) for (const key of ["x", "y", "w", "h"]) if (Number.isFinite(node[key])) item[key] = node[key];
    nodes.push(item);
    ids.add(id);
  }
  for (const edge of value.edges || []) {
    if (!edge || typeof edge !== "object" || Array.isArray(edge)) fail("Each edge must be an object");
    const from = clean(edge.from),
      to = clean(edge.to);
    if (!ids.has(from) || !ids.has(to)) {
      if (revise || lanes.length) fail("Every edge must reference existing node ids");
      continue; // Legacy unlaned flow imports ignore dangling endpoints.
    }
    const item = { from, to };
    if (clean(edge.label)) item.label = clean(edge.label);
    if (edge.style) {
      if (!["sync", "async", "error"].includes(edge.style)) fail("Use sync, async or error for edge style");
      item.style = edge.style;
    }
    edges.push(item);
  }
  if (ai && nodes.length < (revise ? 1 : 2)) fail("Return a complete flow with labeled nodes");
  if (ai && nodes.length > 1 && !edges.length) fail("Connect the flow with valid edges");
  if (value.layout && !["auto", "LR", "TB"].includes(value.layout)) fail("Use auto, LR or TB for layout");
  return {
    ...(clean(value.title) && { title: clean(value.title) }),
    ...(value.layout && { layout: value.layout }),
    ...(lanes.length && { lanes }),
    nodes,
    edges,
  };
}

export function edgeStyle(el) {
  if (el.strokeColor?.toLowerCase() === ERROR_INK) return "error";
  if (el.strokeStyle === "dashed") return "async";
  return meta(el)?.role === "edge" || el.strokeStyle === "solid" ? "sync" : undefined;
}
