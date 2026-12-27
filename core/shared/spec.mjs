import { ERROR_INK, meta } from "./graph.mjs";
import { symbolLines, validSymbol } from "./symbols.mjs";
import { layoutFlow } from "./layout.mjs";

// spec.mjs — single source of truth for m4rk flow/note layout and Excalidraw
// skeletons. Shared by the Node bridge (bridge/elements.mjs) and the React app
// (apps/m4rk/src/App.tsx) so CLI-drawn and AI-drawn diagrams match identically.

// Authored for a light canvas: Excalidraw's dark theme inverts both fill and
// stroke, so these read cleanly on m4rk's dark canvas and on paper.
export const NODE_STYLE = {
  step: { bg: "#f4f4f4", stroke: "#1e1e1e" },
  decision: { bg: "#f7f0dd", stroke: "#8a6d2f" },
  person: { bg: "#eef7e8", stroke: "#4a7a28" },
  system: { bg: "#eaf2fb", stroke: "#3f6d9e" },
  note: { bg: "#f7edc8", stroke: "#3a2f10" },
};

export const NOTE_STYLE = {
  amber: { bg: "#f7edc8", stroke: "#3a2f10" },
  green: { bg: "#eef7e8", stroke: "#4a7a28" },
  red: { bg: "#fbe9e9", stroke: "#a33a3a" },
  ink: { bg: "#f4f4f4", stroke: "#1e1e1e" },
};

const OWNERS = [
  { bg: "#e1f6f1", stroke: "#116b65" },
  { bg: "#e7f0ff", stroke: "#255a9b" },
  { bg: "#f0eaff", stroke: "#634897" },
  { bg: "#ebf0f3", stroke: "#415464" },
];

const NOTE_W = 268;
const NOTE_H = 120;

const asArray = (value) => (Array.isArray(value) ? value : []);

function nodeShape(kind) {
  switch (kind) {
    case "decision":
      return "diamond";
    case "person":
      return "ellipse";
    default:
      return "rectangle";
  }
}

export function layoutNodes(nodes, edges) {
  const unique = new Map();
  for (const node of nodes) if (node?.id != null) unique.set(String(node.id), { ...node, id: String(node.id) });
  const valid = edges
    .filter((e) => e && unique.has(String(e.from)) && unique.has(String(e.to)))
    .map((e) => ({ ...e, from: String(e.from), to: String(e.to) }));
  return layoutFlow([...unique.values()], valid).pos;
}

/** Border-to-border endpoints. Right edge -> left edge when the target is to the
 *  right, left -> right when looping back, otherwise bottom -> top (or top -> bottom). */
export function edgePoints(a, b) {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  if (bc.x > ac.x) {
    return { from: { x: a.x + a.w, y: ac.y }, to: { x: b.x, y: bc.y } };
  }
  if (bc.x < ac.x && Math.abs(bc.x - ac.x) > Math.abs(bc.y - ac.y)) {
    return { from: { x: a.x, y: ac.y }, to: { x: b.x + b.w, y: bc.y } };
  }
  if (bc.y < ac.y) {
    return { from: { x: ac.x, y: a.y }, to: { x: bc.x, y: b.y + b.h } };
  }
  return { from: { x: ac.x, y: a.y + a.h }, to: { x: bc.x, y: b.y } };
}

/**
 * spec -> Excalidraw element skeleton (pre-conversion). Every entry gets a
 * unique id because the converter resolves `start`/`end` through those ids.
 */
export function specToSkeleton(spec, options = {}) {
  const source = spec || {};
  const ids = new Map();
  const nodes = [];
  for (const n of asArray(source.nodes)) {
    if (!n || typeof n !== "object") continue;
    const id = String(n.id ?? "n" + (nodes.length + 1));
    if (ids.has(id)) continue;
    ids.set(id, "node-" + nodes.length);
    nodes.push({ ...n, id });
  }
  const edges = asArray(source.edges)
    .filter((e) => e && ids.has(String(e.from)) && ids.has(String(e.to)))
    .map((e) => ({ ...e, from: String(e.from), to: String(e.to) }));
  const lanes = asArray(source.lanes).filter((l) => l && nodes.some((n) => n.lane === l.id));
  const notes = asArray(source.notes).filter((n) => n && typeof n === "object");
  const { pos, frames, routes, area } = layoutFlow(nodes, edges, lanes, source.layout, options);
  const skeleton = [];
  const tag = (role, fields) => ({ m4rk: { version: 2, role, ...fields } });
  nodes.forEach((node, index) => {
    const { x, y, w, h, fontSize } = pos.get(node.id);
    const symbol = validSymbol(node.symbol) && (!node.kind || node.kind === "system") ? node.symbol : null;
    const kind = symbol ? "system" : Object.hasOwn(NODE_STYLE, node.kind) ? node.kind : "step";
    const owner = lanes.findIndex((l) => l.id === node.lane);
    const style = owner >= 0 && kind !== "decision" ? OWNERS[owner % OWNERS.length] : NODE_STYLE[kind];
    skeleton.push({
      id: ids.get(node.id),
      type: nodeShape(kind),
      x,
      y,
      width: w,
      height: h,
      customData: tag("node", {
        nodeId: node.id,
        ...(symbol && { symbol }),
        kind,
        order: index,
        laneId: node.lane,
        ...(source.title && { title: source.title }),
        layout: source.layout || "auto",
      }),
      backgroundColor: style.bg,
      strokeColor: style.stroke,
      strokeWidth: kind === "system" ? 3 : 2,
      fillStyle: "solid",
      roughness: 0,
      roundness: nodeShape(kind) === "rectangle" ? { type: 3 } : null,
      label: {
        text: [node.label ?? node.id, node.subtitle].filter(Boolean).join("\n"),
        fontSize,
        strokeColor: "#19252f",
        fontFamily: 2,
        textAlign: "center",
        verticalAlign: symbol ? "bottom" : "middle",
      },
    });
    if (symbol) {
      symbolLines(symbol, x + w / 2 - 15, y + 8, style.stroke).forEach((line, i) => {
        skeleton.push({ ...line, id: "stroke-" + index + "-" + i,
          customData: { m4rkStroke: true, ...tag("symbol", { host: node.id, order: i }) } });
      });
    }
  });
  for (const { edge, index, points, labelPosition } of routes) {
    const [x, y] = points[0];
    skeleton.push({
      id: "edge-" + index,
      type: "arrow",
      x,
      y,
      points: points.map(([u, v]) => [u - x, v - y]),
      start: { id: ids.get(edge.from) },
      end: { id: ids.get(edge.to) },
      roundness: null,
      customData: tag("edge", { style: edge.style || "sync" }),
      strokeColor: edge.style === "error" ? ERROR_INK : "#465965",
      strokeStyle: edge.style === "async" ? "dashed" : "solid",
      roughness: 0,
      strokeWidth: 2,
      endArrowhead: "arrow",
      ...(edge.label && { label: { text: String(edge.label), fontSize: 14, fontFamily: 2, labelPosition } }),
    });
  }
  frames.forEach((frame, order) => {
    skeleton.push({
      id: "lane-" + order,
      type: "frame",
      name: [frame.label, frame.subtitle].filter(Boolean).join(" · "),
      x: frame.x,
      y: frame.y,
      width: frame.w,
      height: frame.h,
      children: nodes.filter((n) => n.lane === frame.id).map((n) => ids.get(n.id)),
      customData: tag("lane", { laneId: frame.id, order }),
    });
  });

  if (notes.length) {
    const bottom = area ? area.y + area.h : 0;
    notes.forEach((note, i) => {
      const color = NOTE_STYLE[note.color] ? note.color : "amber";
      const style = NOTE_STYLE[color];
      const w = Number.isFinite(note.w) && note.w > 0 ? note.w : NOTE_W;
      const h = Number.isFinite(note.h) && note.h > 0 ? note.h : NOTE_H;
      skeleton.push({
        id: `note-${i}`,
        type: "stickynote",
        ...(nodes.length && { customData: tag("note", { order: i }) }),
        x: Number.isFinite(note.x) ? note.x : (area?.x || 0) + i * (w + 28),
        y: Number.isFinite(note.y) ? note.y : bottom + 56,
        width: w,
        height: h,
        baseHeight: h,
        backgroundColor: style.bg,
        strokeColor: style.stroke,
        strokeWidth: 2,
        roughness: 1,
        label: {
          text: String(note.text ?? ""),
          fontSize: 14,
          fontFamily: 2,
          textAlign: "left",
          verticalAlign: "top",
        },
      });
    });
  }

  return skeleton;
}

// The converter propagates a frame to ALL bindings, including arrows whose
// other endpoint is outside it. Resolve membership using the final native ids.
export function convertFlow(spec, convert, options = {}) {
  const skeleton = specToSkeleton(spec, options);
  if (!skeleton.length) return [];
  const elements = convert(skeleton, { regenerateIds: true });
  const id = options.flowId || elements.find((el) => meta(el)?.role === "node")?.id;
  if (!id) return elements;
  const frames = new Map(skeleton.filter((el) => el.type === "frame").map((el) => [meta(el).laneId, el]));
  const byId = new Map(elements.map((el) => [el.id, el]));
  for (const el of elements) {
    const data = meta(el);
    if (!data) continue;
    data.flowId = id;
    if (el.type === "frame") {
      const { x, y, width, height } = frames.get(data.laneId);
      Object.assign(el, { x, y, width, height });
    }
    if (el.type === "arrow") {
      const from = byId.get(el.startBinding?.elementId)?.frameId;
      const to = byId.get(el.endBinding?.elementId)?.frameId;
      el.frameId =
        from &&
        from === to &&
        el.points.every(([dx, dy]) => {
          const f = byId.get(from);
          return (
            el.x + dx >= f.x && el.x + dx <= f.x + f.width && el.y + dy >= f.y && el.y + dy <= f.y + f.height
          );
        })
          ? from
          : null;
    }
  }
  // Group the strokes with their native box and label only after conversion
  // so that repeated placements get independent, globally unique groups.
  const hosts = new Map(elements.filter(el => meta(el)?.symbol).map(el => [meta(el).nodeId, el]));
  for (const host of hosts.values()) host.groupIds = ["symbol-" + host.id];
  for (const el of elements) {
    const host = el.containerId ? byId.get(el.containerId) : hosts.get(meta(el)?.host);
    if (host) {
      el.frameId = host.frameId || null;
      if (meta(host)?.symbol) el.groupIds = host.groupIds;
    }
  }
  return elements;
}
