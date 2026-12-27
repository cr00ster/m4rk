// Positions use a primary (time) axis and a cross (owner) axis.
import { routeEdges } from "./routing.mjs";

import { validSymbol } from "./symbols.mjs";
import { measureLine } from "./metrics.mjs";

function size(node) {
  const decision = node.kind === "decision";
  const factor = decision ? 2 : node.kind === "person" ? 1.45 : 1;
  const fontSize = node.lane || node.subtitle ? 18 : 16;
  const widths = [node.label || node.id, node.subtitle]
    .filter(Boolean)
    .map((s) => measureLine(s, fontSize + "px"));
  const max = Math.max(0, ...widths);
  const w = node.w > 0 ? node.w : Math.ceil(Math.max(174, Math.min(320, (max + 36) * factor)));
  const lines = widths.reduce(
    (n, width) => n + Math.max(1, Math.ceil(width / Math.max(24, w / factor - 20))),
    0
  );
  const icon = validSymbol(node.symbol) && (!node.kind || node.kind === "system");
  const natural = Math.ceil(Math.max(68, ((icon ? 50 : 16) + lines * fontSize * 1.4) * factor));
  const h = node.h > 0 ? Math.max(icon ? natural : 0, node.h) : natural;
  return { w, h, fontSize };
}

function orderGraph(nodes, edges) {
  const byId = new Map(
    nodes.map((n) => [n.id, { ...n, ...size(n), parents: [], children: [], incoming: 0, out: [] }])
  );
  for (const edge of edges) {
    const a = byId.get(edge.from),
      b = byId.get(edge.to);
    if (a && b && a !== b) {
      a.out.push({ b, edge });
      b.incoming++;
    }
  }
  const back = new Set(),
    sorted = [];
  function visit(a) {
    if (a.state) return;
    a.state = 1;
    for (const { b, edge } of a.out.sort(
      (x, y) => Number(x.edge.style === "error") - Number(y.edge.style === "error")
    )) {
      if (b.state === 1) {
        back.add(edge);
        continue;
      }
      a.children.push(b);
      b.parents.push(a);
      visit(b);
    }
    a.state = 2;
    sorted.push(a);
  }
  const all = [...byId.values()];
  all.filter((n) => !n.incoming).forEach(visit);
  all.forEach(visit);
  return { all, sorted: sorted.reverse(), back };
}

// Reorder siblings only. Reject a sweep if it adds crossings.
function minimize(groups, nodes) {
  const position = new Map();
  const index = () =>
    groups.forEach((group) => group.forEach((n, i) => position.set(n, n.owner + i / group.length)));
  const arcs = nodes.flatMap((n) => n.children.filter((c) => c.rank === n.rank + 1).map((c) => [n, c]));
  function crossings() {
    let count = 0;
    arcs.forEach(([a, b], i) => {
      for (let j = 0; j < i; j++) {
        const [c, d] = arcs[j];
        if (a.rank === c.rank && (position.get(a) - position.get(c)) * (position.get(b) - position.get(d)) < 0)
          count++;
      }
    });
    return count;
  }
  index();
  if (nodes.length > 100 || arcs.length > 300) return;
  let best = crossings();
  for (let i = 0; i < 4 && best; i++) {
    const saved = [...groups.values()].map((g) => g.slice());
    const center = (n) => {
      const neighbors = i % 2 ? n.children : n.parents;
      return neighbors.length
        ? neighbors.reduce((s, p) => s + position.get(p), 0) / neighbors.length
        : position.get(n);
    };
    groups.forEach((g) => g.sort((a, b) => center(a) - center(b)));
    index();
    const count = crossings();
    if (count > best) {
      let j = 0;
      groups.forEach((g) => g.splice(0, g.length, ...saved[j++]));
      index();
    } else best = count;
  }
}

function place(graph, lanes, vertical, wrap) {
  const { all, sorted } = graph;
  const main = vertical ? "h" : "w",
    cross = vertical ? "w" : "h";
  const groups = new Map();
  const gap = lanes.length ? 100 : 72;
  for (const n of sorted) {
    n.owner = Math.max(
      0,
      lanes.findIndex((l) => l.id === n.lane)
    );
    n.rank = n.parents.reduce((r, p) => Math.max(r, p.rank + Number(p.owner === n.owner)), 0);
    // A handoff can use the same row. Never double back through a used lane.
    if (lanes.length) {
      while (groups.has(n.owner + "/" + n.rank)) {
        const siblings = groups.get(n.owner + "/" + n.rank);
        if (siblings.some((s) => s.parents.some((p) => n.parents.includes(p)))) break;
        n.rank++;
      }
    }
    const key = n.owner + "/" + n.rank;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n);
  }
  const spot = new Map();
  if (wrap) {
    const w = Math.max(...all.map((n) => n.w)),
      h = Math.max(...all.map((n) => n.h));
    sorted.forEach((n, i) => {
      const row = Math.floor(i / wrap),
        col = row % 2 ? wrap - 1 - (i % wrap) : i % wrap;
      spot.set(n.id, {
        x: col * (w + 112) + (w - n.w) / 2,
        y: row * (h + 78) + (h - n.h) / 2,
        w: n.w,
        h: n.h,
        fontSize: n.fontSize,
      });
    });
    return spot;
  }
  groups.forEach((group) => group.sort((a, b) => all.indexOf(a) - all.indexOf(b)));
  minimize(groups, all);
  const levels = [],
    widths = lanes.map((l) =>
      vertical ? Math.max(190, measureLine(l.label + " " + (l.subtitle || ""), "16px") + 12) : 0
    );
  for (const n of all) {
    widths[n.owner] = Math.max(widths[n.owner] || 0, n[cross]);
    levels[n.rank] = Math.max(levels[n.rank] || 0, n[main]);
  }
  if (lanes.length) {
    for (const group of groups.values()) {
      const owner = group[0].owner;
      widths[owner] = Math.max(
        widths[owner],
        group.reduce((sum, n) => sum + n[cross] + gap, -gap)
      );
    }
  }
  const starts = (sizes, gap) => {
    let next = 0;
    return sizes.map((s) => {
      const p = next;
      next += s + gap;
      return p;
    });
  };
  const ranks = starts(levels, vertical ? 70 : 124);
  const handoff = all.reduce(
    (width, n) =>
      Math.max(
        width,
        ...n.out.filter(({ b }) => b.owner !== n.owner).map(({ edge }) => measureLine(edge.label || "", "14px"))
      ),
    0
  );
  const owners = starts(widths, vertical ? Math.max(156, handoff + 126) : 112);
  for (const group of groups.values()) {
    const owner = group[0].owner;
    const total = group.reduce((s, n) => s + n[cross] + gap, -gap);
    // A return to an earlier owner belongs on the near side of a split.
    if (lanes.length)
      group.sort((a, b) => {
        const destination = (n) => n.children[0]?.owner ?? owner;
        return destination(a) - destination(b);
      });
    let offset = (lanes.length ? owners[owner] + widths[owner] / 2 : 0) - total / 2;
    for (const n of group) {
      const p = ranks[n.rank] + (levels[n.rank] - n[main]) / 2;
      spot.set(n.id, {
        x: vertical ? offset : p,
        y: vertical ? p : offset,
        w: n.w,
        h: n.h,
        fontSize: n.fontSize,
      });
      offset += n[cross] + gap;
    }
  }
  return spot;
}

export function bounds(boxes) {
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

function framesFor(lanes, nodes, pos, vertical) {
  const area = bounds([...pos.values()]);
  // For horizontal lanes, leave the title column clear of vertical handoffs.
  const titleSpace = vertical
    ? 0
    : Math.max(
        0,
        ...lanes.map((l) => measureLine([l.label, l.subtitle].filter(Boolean).join(" · "), "18px") - 72)
      );
  return lanes.map((lane) => {
    const children = nodes.filter((n) => n.lane === lane.id);
    const box = bounds(children.map((n) => pos.get(n.id)));
    const w = Math.max(
      vertical ? box.w : area.w,
      measureLine(lane.label + " " + (lane.subtitle || ""), "16px")
    );
    const inset = vertical ? 38 : 20;
    return {
      ...lane,
      x: (vertical ? box.x + (box.w - w) / 2 : area.x - titleSpace) - 38,
      y: (vertical ? area.y : box.y) - inset,
      w: w + 76 + titleSpace,
      h: (vertical ? area.h : box.h) + inset * 2,
    };
  });
}

function preservePositions(pos, nodes, previous, vertical, graph, wrap) {
  if (!previous?.size) return 0;
  const pairs = nodes.filter((n) => previous.has(n.id) && previous.get(n.id).lane === n.lane);
  if (!pairs.length) return 0;
  const first = pairs[0].id;
  const dx = previous.get(first).x - pos.get(first).x,
    dy = previous.get(first).y - pos.get(first).y;
  const axis = vertical ? "y" : "x";
  let movement = 0;
  for (const n of pairs) {
    const p = pos.get(n.id),
      old = previous.get(n.id);
    movement += Math.abs(p.x + dx - old.x) + Math.abs(p.y + dy - old.y);
    const wanted = { ...p, x: old.x - dx, y: old.y - dy };
    if (n.lane && Math.abs(vertical ? wanted.x - p.x : wanted.y - p.y) > 20) continue;
    if (
      [...pos.values()].some(
        (b) =>
          b !== p &&
          wanted.x < b.x + b.w + 44 &&
          b.x < wanted.x + wanted.w + 44 &&
          wanted.y < b.y + b.h + 44 &&
          b.y < wanted.y + wanted.h + 44
      )
    )
      continue;
    const linked = graph.all.find((a) => a.id === n.id);
    if (
      !wrap &&
      [...linked.parents, ...linked.children].some((other) => {
        const q = pos.get(other.id);
        return (q[axis] - p[axis]) * (q[axis] - wanted[axis]) < 0;
      })
    )
      continue;
    Object.assign(p, wanted);
  }
  return movement / pairs.length;
}

export function layoutFlow(nodes, edges, lanes = [], layout = "auto", options = {}) {
  if (!nodes.length) return { pos: new Map(), frames: [], routes: [] };
  const graph = orderGraph(nodes, edges);
  const linear = graph.sorted.every(
    (n, i) => n.parents.length === Number(i > 0) && n.children.length === Number(i < nodes.length - 1)
  );
  const choices =
    layout === "TB"
      ? [[true]]
      : layout === "LR"
      ? [[false]]
      : lanes.length
      ? [[true], [false]]
      : nodes.length < 6
      ? [[false]]
      : [[false], [true]];
  if (linear && !lanes.length && layout === "auto" && nodes.length >= 6)
    choices.push([false, 3], [false, 4], [false, 5]);
  let best;
  for (const [vertical, wrap] of choices) {
    const pos = place(graph, lanes, vertical, wrap);
    for (const n of nodes) {
      const box = pos.get(n.id);
      if (Number.isFinite(n.x)) box.x = n.x;
      if (Number.isFinite(n.y)) box.y = n.y;
    }
    const movement = preservePositions(pos, nodes, options.previous, vertical, graph, wrap);
    const frames = framesFor(lanes, nodes, pos, vertical);
    const routes = routeEdges(pos, edges, graph.back, frames, nodes);
    const boxes = [...pos.values(), ...frames];
    let penalty = 0;
    for (const route of routes) {
      for (const [x, y] of route.points) boxes.push({ x, y, w: 0, h: 0 });
      if (route.labelBox) boxes.push(route.labelBox);
      penalty += route.penalty;
    }
    const area = bounds(boxes);
    const fit = Math.max(area.w / (options.width || 1050), (area.h + 40) / (options.height || 740));
    const score = fit * 1000 + movement + penalty + (lanes.length && !vertical ? 80 : 0);
    if (!best || score < best.score) best = { pos, frames, routes, score, vertical, area };
  }
  return best;
}
