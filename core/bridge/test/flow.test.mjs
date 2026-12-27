import test from "node:test";
import assert from "node:assert/strict";
import { specToElements, specToSkeleton } from "../elements.mjs";
import { fixtures } from "./flows.mjs";
import { partitionFlowElements, reconcileFlow } from "../../shared/flow.mjs";
import { extractSceneGraph } from "../ai.mjs";
import { meta } from "../../shared/graph.mjs";

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
for (const [name, spec] of Object.entries(fixtures))
  test("flow geometry / " + name, () => {
    assert.deepEqual(specToSkeleton(spec), specToSkeleton(spec));
    const elements = specToElements(spec);
    const boxes = elements.filter((e) => meta(e)?.role === "node");
    const arrows = elements.filter((e) => e.type === "arrow");
    const frames = elements.filter((e) => e.type === "frame");
    const byId = new Map(elements.map((e) => [e.id, e]));
    assert.equal(boxes.length, spec.nodes.length);
    assert.equal(frames.length, spec.lanes?.length || 0);
    assert.equal(arrows.length, spec.edges.length);
    const labels = elements.filter((e) => e.type === "text" && byId.get(e.containerId)?.type === "arrow");
    for (const list of [frames, [...boxes, ...labels]])
      for (const a of list)
        for (const b of list) {
          if (a !== b)
            assert.ok(!overlaps(a, b), "overlap " + JSON.stringify([meta(a) || a.text, meta(b) || b.text]));
        }
    for (const b of boxes) {
      const f = byId.get(b.frameId);
      assert.equal(meta(f)?.laneId, meta(b).laneId);
      if (f)
        assert.ok(
          b.x >= f.x && b.x + b.width <= f.x + f.width && b.y >= f.y && b.y + b.height <= f.y + f.height
        );
    }
    for (const arrow of arrows) {
      const a = byId.get(arrow.startBinding?.elementId),
        b = byId.get(arrow.endBinding?.elementId);
      assert.ok(a && b, "bindings " + JSON.stringify(arrow.points));
      if (a.frameId !== b.frameId) assert.equal(arrow.frameId, null);
      const points = arrow.points.map(([x, y]) => [arrow.x + x, arrow.y + y]);
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i - 1],
          [u, v] = points[i];
        const s = { x: Math.min(x, u), y: Math.min(y, v), width: Math.abs(x - u), height: Math.abs(y - v) };
        const msg = meta(a).nodeId + "->" + meta(b).nodeId + " " + JSON.stringify(points);
        assert.ok(Math.min(s.width, s.height) < 0.1, "diagonal " + msg);
        for (const box of [...boxes, ...labels]) {
          if (box === a || box === b || box.containerId === arrow.id) continue;
          assert.ok(!overlaps(s, box), "crosses " + (box.text || meta(box).nodeId) + " " + msg);
        }
      }
    }
  });

test("Revise isolates two diagrams and manual work, including selection by bound text", () => {
  const first = specToElements(fixtures.partner);
  const second = specToElements(fixtures.simple);
  const manual = [
    { type: "rectangle", id: "user" },
    { type: "stickynote", id: "note" },
    { type: "image", id: "screenshot" },
    { type: "freedraw", id: "ink" },
  ];
  const all = [...first, ...second, ...manual];
  assert.deepEqual(partitionFlowElements(all).flow, second);
  const text = first.find((el) => el.type === "text");
  const current = partitionFlowElements(all, [text.id]);
  assert.deepEqual(current.keep, [...second, ...manual]);
  assert.deepEqual(current.flow, first);
  assert.ok(partitionFlowElements(all, [text.id, second[0].id]).ambiguous);
  const edited = all.map((el) => (el === text ? { ...el, version: el.version + 1 } : el));
  assert.notEqual(partitionFlowElements(edited, [], current).stamp, current.stamp);
  const reduced = structuredClone(fixtures.partner);
  reduced.nodes = reduced.nodes.filter((n) => n.id !== "fix");
  reduced.edges = reduced.edges.filter((e) => e.from !== "fix" && e.to !== "fix");
  const next = specToElements(reduced);
  const result = reconcileFlow(first, next);
  const active = result.filter((el) => !el.isDeleted);
  assert.deepEqual(extractSceneGraph(active), extractSceneGraph(next));
  assert.equal(active[0].id, first[0].id);
  assert.ok(result.find((el) => meta(el)?.nodeId === "fix").isDeleted);
  for (const el of result) assert.ok(el.version > first.find((old) => old.id === el.id).version);
});

test("Revise preserves visible frame names, ownership, line breaks and style edits", () => {
  const elements = specToElements(fixtures.partner);
  const lane = elements.find((e) => meta(e)?.role === "lane" && meta(e).laneId === "rail");
  lane.name = "Rail · Revised";
  const node = elements.find((e) => meta(e)?.nodeId === "submit");
  node.frameId = lane.id;
  const arrow = elements.find((e) => e.type === "arrow" && e.strokeStyle === "dashed");
  arrow.strokeStyle = "solid";
  const graph = extractSceneGraph(elements, [arrow.id]);
  assert.equal(graph.nodes[0].lane, "rail");
  assert.equal(graph.nodes[0].subtitle, "Investment amount");
  assert.equal(graph.lanes[1].label, "Rail");
  assert.equal(graph.lanes[1].subtitle, "Revised");
  assert.equal(graph.edges.at(-1).style, "sync");
  assert.ok(graph.edges.at(-1).selected);
  assert.ok(!graph.nodes.some((n) => n.selected));
});

test("legacy revision follows only the selected connected component", () => {
  const untagged = specToElements(fixtures.simple).map((el) => ({ ...el, customData: undefined }));
  const unrelated = { id: "manual", type: "rectangle" };
  const { flow, keep } = partitionFlowElements([...untagged, unrelated], [untagged[0].id]);
  assert.deepEqual(flow, untagged);
  assert.deepEqual(keep, [unrelated]);
});

test("retry loops start at the request and sibling ordering removes the avoidable crossing", () => {
  for (const spec of [fixtures.partner, fixtures.webhook]) {
    const positions = new Map(specToSkeleton(spec).map((e) => [meta(e)?.nodeId, e]));
    const submit = positions.get("submit"),
      correction = positions.get("fix") || positions.get("correct");
    assert.ok(submit.y < correction.y);
    assert.equal(submit.y, (positions.get("check") || positions.get("validate")).y);
  }
  const branch = new Map(specToSkeleton({ ...fixtures.branch, layout: "LR" }).map((e) => [meta(e)?.nodeId, e]));
  assert.ok((branch.get("b").y - branch.get("c").y) * (branch.get("e").y - branch.get("d").y) > 0);
  const long = specToSkeleton(fixtures.onboarding).filter((e) => e.type === "rectangle");
  assert.ok(Math.max(...long.map((n) => n.x + n.width)) < 1300);
  const arrows = specToSkeleton(fixtures.opposing).filter((e) => e.type === "arrow");
  assert.ok(Math.abs(arrows[0].y - arrows[1].y) >= 28);
});
