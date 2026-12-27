import assert from "node:assert/strict";
import test from "node:test";

import { diffElements, mergeElements, mergeFiles } from "../../shared/merge.mjs";

test("mergeElements keeps higher version and tie-breaks by lower versionNonce", () => {
  const local = [
    { id: "a", version: 2, versionNonce: 500, x: 10 },
    { id: "b", version: 3, versionNonce: 200, x: 20 },
  ];
  const remote = [
    { id: "a", version: 3, versionNonce: 900, x: 99 }, // higher version wins
    { id: "b", version: 3, versionNonce: 100, x: 88 }, // same version, lower nonce wins
    { id: "c", version: 1, versionNonce: 10, x: 30 }, // new remote element appended
  ];
  const merged = mergeElements(local, remote);
  assert.deepEqual(
    merged.map((e) => [e.id, e.x]),
    [
      ["a", 99],
      ["b", 88],
      ["c", 30],
    ],
  );
});

test("mergeElements propagates tombstones (isDeleted: true with higher version)", () => {
  const local = [{ id: "a", version: 2, isDeleted: false }];
  const remote = [{ id: "a", version: 3, isDeleted: true }];
  const merged = mergeElements(local, remote);
  assert.equal(merged[0].isDeleted, true);
  assert.equal(merged[0].version, 3);
});

test("diffElements emits only changed elements and mergeFiles unions by id", () => {
  const sent = new Map();
  const els = [
    { id: "a", version: 1, versionNonce: 1, isDeleted: false },
    { id: "b", version: 1, versionNonce: 2, isDeleted: false },
  ];
  assert.equal(diffElements(els, sent).length, 2);
  assert.equal(diffElements(els, sent).length, 0);
  const next = [els[0], { id: "b", version: 2, versionNonce: 3, isDeleted: false }];
  assert.deepEqual(
    diffElements(next, sent).map((e) => e.id),
    ["b"],
  );

  const files = mergeFiles({ f1: { id: "f1" } }, { f1: { id: "dup" }, f2: { id: "f2" } });
  assert.deepEqual(Object.keys(files).sort(), ["f1", "f2"]);
  assert.equal(files.f1.id, "f1");
});
