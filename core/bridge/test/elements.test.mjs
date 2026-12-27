import assert from "node:assert/strict";
import test from "node:test";

import {
  appendToScene,
  convertSkeleton,
  edgePoints,
  layoutNodes,
  sceneBounds,
  specToElements,
  specToSkeleton,
} from "../elements.mjs";

test("bound arrow placement preserves orthogonal waypoints and the label segment", () => {
  const elements = convertSkeleton([
    { id: "a", type: "rectangle", x: 0, y: 0, width: 160, height: 80 },
    { id: "b", type: "rectangle", x: 380, y: 200, width: 160, height: 80 },
    {
      id: "edge", type: "arrow", x: 160, y: 40,
      points: [[0, 0], [110, 0], [110, 200], [220, 200]],
      start: { id: "a" }, end: { id: "b" },
      label: { text: "Verified", labelPosition: 0.42, fontSize: 14, fontFamily: 2 },
    },
  ]);
  const arrow = elements.find((el) => el.type === "arrow");
  const boxes = elements.filter((el) => el.type === "rectangle");
  assert.equal(arrow.startBinding?.elementId, boxes[0].id);
  assert.equal(arrow.endBinding?.elementId, boxes[1].id);
  const points = arrow.points.map(([x, y]) => [x + arrow.x, y + arrow.y]);
  assert.deepEqual(points.slice(1, -1), [[270, 40], [270, 240]]);
  assert.ok(Math.abs(points[0][1] - 40) < 0.01 && Math.abs(points.at(-1)[1] - 240) < 0.01);
  const label = elements.find((el) => el.containerId === arrow.id);
  assert.ok(Math.abs(label.x + label.width / 2 - 270) < 1);
  assert.ok(Math.abs(label.y + label.height / 2 - (40 + 420 * 0.42 - 110)) < 1);
});

const spec = {
  nodes: [
    { id: "a", label: "Order accepted", kind: "step" },
    { id: "b", label: "Ledger reserve", kind: "system" },
    { id: "c", label: "Settle now?", kind: "decision" },
    { id: "d", label: "Saman", kind: "person" },
  ],
  edges: [
    { from: "a", to: "b", label: "DvP" },
    { from: "b", to: "c" },
    { from: "c", to: "d", label: "approve" },
  ],
  notes: [{ text: "US Bank webhook retries are unproven.", color: "red" }],
};

test("specToSkeleton gives every entry a unique id", () => {
  const skeleton = specToSkeleton(spec);
  const ids = skeleton.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "skeleton ids are unique");
  assert.equal(skeleton.filter((entry) => entry.type === "arrow").length, 3);
  assert.ok(skeleton.some((entry) => entry.type === "stickynote"));
});

test("specToElements produces bound arrows on real node ids", () => {
  const elements = specToElements(spec);
  const nodes = elements.filter((el) => ["rectangle", "diamond", "ellipse"].includes(el.type));
  const arrows = elements.filter((el) => el.type === "arrow");
  assert.equal(nodes.length, 4);
  assert.equal(arrows.length, 3);

  const nodeIds = new Set(nodes.map((el) => el.id));
  for (const arrow of arrows) {
    assert.equal(arrow.type, "arrow");
    assert.equal(arrow.endArrowhead, "arrow");
    assert.ok(nodeIds.has(arrow.startBinding?.elementId), "startBinding.elementId is a node id");
    assert.ok(nodeIds.has(arrow.endBinding?.elementId), "endBinding.elementId is a node id");
  }

  const labelled = arrows.find((arrow) => arrow.boundElements?.some((bound) => bound.type === "text"));
  assert.ok(labelled, "labelled edge carries its bound text");
  const label = elements.find((el) => el.type === "text" && el.containerId === labelled.id);
  assert.equal(label?.text, "DvP");

  for (const node of nodes) {
    const text = elements.find((el) => el.type === "text" && el.containerId === node.id);
    assert.ok(text, "every node has a label");
    assert.equal(text.fontSize, 16);
    assert.equal(text.fontFamily, 2);
  }
});

test("sticky notes use the 268x120 contract", () => {
  const elements = specToElements(spec);
  const note = elements.find((el) => el.type === "stickynote");
  assert.ok(note);
  assert.equal(note.width, 268);
  assert.equal(note.height, 120);
  assert.equal(note.baseHeight, 120);
  const text = elements.find((el) => el.type === "text" && el.containerId === note.id);
  // the editor auto-wraps sticky-note text to the note width
  assert.equal(String(text?.text || "").replace(/\s+/g, " ").trim(), "US Bank webhook retries are unproven.");
  assert.equal(text?.fontSize <= 14, true, "label font size is capped at 14");
});

test("layout puts roots at x=0 and children to the right", () => {
  const position = layoutNodes(spec.nodes, spec.edges);
  assert.equal(position.get("a").x, 0);
  assert.ok(position.get("b").x > position.get("a").x, "b is right of a");
  assert.ok(position.get("c").x > position.get("b").x, "c is right of b");
  assert.ok(position.get("d").x > position.get("c").x, "d is right of c");
  // several roots share column 0, stacked and vertically centred
  const stacked = layoutNodes(
    [
      { id: "r1", label: "root one" },
      { id: "r2", label: "root two" },
      { id: "r3", label: "root three" },
    ],
    [],
  );
  assert.deepEqual(new Set([...stacked.values()].map((spot) => spot.x)), new Set([0]));
  const ys = [...stacked.values()].map((spot) => spot.y);
  assert.ok(Math.min(...ys) < 0 && Math.max(...ys) > 0, "stack is centred around y=0");

  // retry cycles must not push earlier steps to the right of the decision node
  const cyclic = layoutNodes(
    [
      { id: "open", label: "Open app" },
      { id: "auth", label: "Auth" },
      { id: "check", label: "Valid?" },
      { id: "done", label: "Product" },
    ],
    [
      { from: "open", to: "auth" },
      { from: "auth", to: "check" },
      { from: "check", to: "auth", label: "retry" },
      { from: "check", to: "done", label: "yes" },
    ],
  );
  assert.ok(cyclic.get("open").x < cyclic.get("auth").x);
  assert.ok(cyclic.get("auth").x < cyclic.get("check").x);
  assert.ok(cyclic.get("check").x < cyclic.get("done").x);
});

test("edgePoints connects borders: right->left, else bottom->top", () => {
  const right = edgePoints({ x: 0, y: 0, w: 100, h: 60 }, { x: 300, y: 0, w: 100, h: 60 });
  assert.deepEqual(right.from, { x: 100, y: 30 });
  assert.deepEqual(right.to, { x: 300, y: 30 });
  const below = edgePoints({ x: 0, y: 0, w: 100, h: 60 }, { x: 0, y: 200, w: 100, h: 60 });
  assert.deepEqual(below.from, { x: 50, y: 60 });
  assert.deepEqual(below.to, { x: 50, y: 200 });
});

test("unknown edge endpoints are skipped, empty specs are no-ops", () => {
  const elements = specToElements({ nodes: [{ id: "a", label: "A" }], edges: [{ from: "a", to: "ghost" }] });
  assert.equal(elements.filter((el) => el.type === "arrow").length, 0);
  assert.equal(specToElements({}).length, 0);
  assert.equal(specToElements(null).length, 0);
});

test("appendToScene keeps appState/files and places new content to the right", () => {
  const base = {
    type: "excalidraw",
    version: 2,
    source: "m4rk",
    elements: [
      {
        id: "existing",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 200,
        height: 80,
        isDeleted: false,
      },
    ],
    appState: { theme: "dark" },
    files: { keep: { id: "keep" } },
  };
  const result = appendToScene(base, { nodes: [{ id: "n", label: "Next" }] });
  assert.ok(result.added > 0);
  assert.equal(result.scene.appState, base.appState, "appState object reused, not replaced");
  assert.ok(result.scene.files.keep);
  const bounds = sceneBounds(result.scene.elements);
  const node = result.elements.find((el) => el.type === "rectangle");
  assert.ok(node.x > 200, "new node placed right of existing content");

  const noop = appendToScene(base, {});
  assert.equal(noop.added, 0);
  assert.equal(noop.scene.elements.length, base.elements.length);
});

test("explicit note coordinates are honoured", () => {
  const result = appendToScene(
    { type: "excalidraw", version: 2, source: "m4rk", elements: [], appState: {}, files: {} },
    { notes: [{ text: "pinned", x: 640, y: 480 }] },
    { place: "exact" },
  );
  const note = result.elements.find((el) => el.type === "stickynote");
  assert.equal(note.x, 640);
  assert.equal(note.y, 480);
});
