import { measureLine } from "./metrics.mjs";

const overlap = (a, b, pad = 0) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const segment = ([x, y], [u, v]) => ({
  x: Math.min(x, u),
  y: Math.min(y, v),
  w: Math.abs(x - u),
  h: Math.abs(y - v),
});
const directions = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];
const port = (box, [dx, dy], offset) => [
  box.x + ((1 + dx) * box.w) / 2 + Math.abs(dy) * offset,
  box.y + ((1 + dy) * box.h) / 2 + Math.abs(dx) * offset,
];
const outward = ([x, y], [u, v], [dx, dy]) => (u - x) * dx + (v - y) * dy >= 18;

function labelSpace(width, points, length, obstacles, occupied, borders) {
  let passed = 0,
    best;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1],
      [u, v] = points[i];
    const size = Math.abs(u - x) + Math.abs(v - y);
    const room = (x === u ? 24 : width) / 2 + 8;
    for (const t of [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75]) {
      const distance = passed + t * size;
      const box = { x: x + (u - x) * t - width / 2, y: y + (v - y) * t - 12, w: width, h: 24 };
      const cost =
        (obstacles.some((b) => overlap(box, b, 5)) ? 100000 : 0) +
        (occupied.some((b) => overlap(box, b, 4)) ? 2000 : 0) +
        (borders.some((b) => overlap(box, b, 2)) ? 140 : 0) +
        (Math.min(t, 1 - t) * size < room ? 300 : 0) +
        Math.abs(distance - length / 2) * 0.1;
      if (!best || cost < best.cost) best = { cost, labelPosition: distance / length, labelBox: box };
    }
    passed += size;
  }
  return best;
}

// Enumerate facing ports, corners and free tracks. Cost strongly prefers a
// clear corridor over a short route, then fewer crossings, bends and pixels.
export function routeEdges(pos, edges, back, frames, nodes) {
  const boxes = [...pos.values()];
  const obstacles = boxes.concat(
    frames.map((f) => ({
      x: f.x,
      y: f.y - 30,
      w: Math.min(f.w, measureLine([f.label, f.subtitle].filter(Boolean).join(" · "), "18px")),
      h: 26,
    }))
  );
  const borders = frames.flatMap(({ x, y, w, h }) => [
    { x, y, w: 0, h },
    { x: x + w, y, w: 0, h },
    { x, y, w, h: 0 },
    { x, y: y + h, w, h: 0 },
  ]);
  const kinds = new Map(nodes.map((n) => [n.id, n.kind]));
  const occupied = [],
    labels = [],
    routes = [],
    used = new Map();
  const counts = new Map();
  const pair = (e) => JSON.stringify([e.from, e.to].sort());
  for (const e of edges) counts.set(pair(e), (counts.get(pair(e)) || 0) + 1);
  const distance = (e) => {
    const a = pos.get(e.from),
      b = pos.get(e.to);
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + (back.has(e) || e.style === "error" ? 10000 : 0);
  };
  const order = edges.map((e, i) => ({ e, i })).sort((a, b) => distance(a.e) - distance(b.e));
  const axes = ["x", "y"].map((axis, i) => {
    const end = (b) => b[axis] + b[i ? "h" : "w"];
    const lo = Math.min(...obstacles.map((b) => b[axis])),
      hi = Math.max(...obstacles.map(end));
    const inner = new Set();
    for (const box of boxes) {
      inner.add(box[axis] - 34);
      inner.add(end(box) + 34);
    }
    return { lo, hi, inner: [...inner].filter((x) => x > lo && x < hi) };
  });
  let bypass = 0;
  for (const { e, i } of order) {
    const a = pos.get(e.from),
      b = pos.get(e.to);
    const returning = back.has(e) || e.style === "error";
    const key = pair(e),
      count = counts.get(key),
      index = used.get(key) || 0;
    used.set(key, index + 1);
    const offset = (index - (count - 1) / 2) * Math.min(32, 40 / Math.max(1, count - 1));
    const shift = (id) => (["decision", "person"].includes(kinds.get(id)) ? 0 : offset);
    const width = e.label ? Math.ceil(measureLine(e.label, "14px")) + 16 : 0;
    const gap = 52 + (bypass % 6) * 32;
    const tracks = axes.map(({ lo, hi, inner }) => [hi + gap, lo - gap, ...inner]);
    let best;
    function consider(points, outer = false) {
      const parts = [];
      let length = 0,
        penalty = 0;
      for (let j = 1; j < points.length; j++) {
        const s = segment(points[j - 1], points[j]);
        if (s.w + s.h < 1) return;
        length += s.w + s.h;
        parts.push(s);
        for (const obstacle of obstacles) {
          if ((obstacle === a && j === 1) || (obstacle === b && j === points.length - 1)) continue;
          if (overlap(s, obstacle, 12)) penalty += 1000000;
        }
        if (labels.some((rect) => overlap(rect, s, 5))) penalty += 100000;
        for (const other of occupied) {
          if (overlap(s, other, 3)) penalty += !!s.w === !!other.w ? 4000 : 170;
        }
      }
      const cost =
        length + (points.length - 2) * 42 + penalty + (returning && !outer && points.length > 2 ? 70 : 0);
      if (best && cost >= best.cost) return;
      const label = width
        ? labelSpace(width, points, length, obstacles.concat(labels), occupied, borders)
        : null;
      const total = cost + (label?.cost || 0);
      if (!best || total < best.cost) {
        best = {
          points,
          parts,
          cost: total,
          outer,
          labelBox: label?.labelBox,
          labelPosition: label?.labelPosition,
          penalty: penalty + (label?.cost || 0) + (points.length - 2) * 12,
        };
      }
    }
    // A clear, aligned, facing pair is already the shortest possible route.
    // Try that first so a long chain doesn't enumerate every bypass per edge.
    const dx = b.x + b.w / 2 - (a.x + a.w / 2);
    const dy = b.y + b.h / 2 - (a.y + a.h / 2);
    if ((!dx || !dy) && a !== b && shift(e.from) === shift(e.to)) {
      const direction = [Math.sign(dx), Math.sign(dy)];
      const p = port(a, direction, shift(e.from));
      const q = port(b, [-direction[0], -direction[1]], shift(e.to));
      if (outward(p, q, direction)) consider([p, q]);
    }
    if (!best || best.penalty > 0) {
      for (const da of directions)
        for (const db of directions) {
          const p = port(a, da, shift(e.from)),
            q = port(b, db, shift(e.to));
          const [x, y] = p,
            [u, v] = q;
          if (a === b) {
            if (da[0] && db[1]) {
              const r = x + da[0] * Math.max(56, width + 12),
                t = v + db[1] * 54;
              consider([p, [r, y], [r, t], [u, t], q], true);
            }
            continue;
          }
          if ((da[0] !== 0 && db[1] !== 0) || (da[1] !== 0 && db[0] !== 0)) {
            const turn = da[0] ? [u, y] : [x, v];
            if (outward(p, turn, da) && outward(q, turn, db)) consider([p, turn, q]);
            continue;
          }
          const axis = da[0] ? 0 : 1;
          if (p[1 - axis] === q[1 - axis]) {
            if (outward(p, q, da) && outward(q, p, db)) consider([p, q]);
            continue;
          }
          const candidates = [(p[axis] + q[axis]) / 2, ...tracks[axis]];
          candidates.forEach((t, k) => {
            const c = axis ? [x, t] : [t, y],
              d = axis ? [u, t] : [t, v];
            if (outward(p, c, da) && outward(q, d, db)) consider([p, c, d, q], k === 1 || k === 2);
          });
        }
    }
    if (!best) continue; // coincident manually positioned endpoints
    if (best.outer) bypass++;
    occupied.push(...best.parts);
    if (best.labelBox) labels.push(best.labelBox);
    routes.push({ ...best, edge: e, index: i });
  }
  return routes.sort((a, b) => a.index - b.index);
}
