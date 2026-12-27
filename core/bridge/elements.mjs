// elements.mjs — turn an agent-friendly spec ({nodes,edges,notes}) into real
// Excalidraw elements, using the editor's own converter so a bridge-written
// board is exactly what the app would draw.
//
// No browser here: the converter needs text metrics. We install a deterministic
// approximation (advance width from the font's px size) once, before use.
import { measureLine } from "../shared/metrics.mjs";
import { convertFlow, edgePoints, layoutNodes, specToSkeleton } from "../shared/spec.mjs";
import { convertToExcalidrawElements, setCustomTextMetricsProvider } from "./vendor/convert.mjs";

export { edgePoints, layoutNodes, measureLine, specToSkeleton };

setCustomTextMetricsProvider({ getLineWidth: measureLine });

/** The converter's Scene constructor leaves a 60s debounce timer behind.
 *  Unref timers created while converting so CLI/tests can exit naturally. */
function unrefTimers(fn) {
  const st = globalThis.setTimeout;
  const si = globalThis.setInterval;
  globalThis.setTimeout = (...args) => {
    const handle = st(...args);
    if (handle && typeof handle.unref === "function") handle.unref();
    return handle;
  };
  globalThis.setInterval = (...args) => {
    const handle = si(...args);
    if (handle && typeof handle.unref === "function") handle.unref();
    return handle;
  };
  try {
    return fn();
  } finally {
    globalThis.setTimeout = st;
    globalThis.setInterval = si;
  }
}

const asArray = (value) => (Array.isArray(value) ? value : []);

/** spec -> validated Excalidraw elements (bound arrows, real ids). */
export function specToElements(spec) {
  return convertFlow(spec, convertSkeleton);
}

export function convertSkeleton(skeleton) {
  if (!skeleton.length) return [];
  return unrefTimers(() => convertToExcalidrawElements(skeleton, { regenerateIds: true }));
}

/** Bounding box of non-deleted elements, or null. */
export function sceneBounds(elements) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const element of asArray(elements)) {
    if (!element || element.isDeleted) continue;
    const x = Number(element.x);
    const y = Number(element.y);
    const w = Number(element.width);
    const h = Number(element.height);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    count += 1;
    for (const [dx,dy] of element.type === "arrow" ? element.points || [] : []) {
      minX = Math.min(minX, x + dx);
      minY = Math.min(minY, y + dy);
      maxX = Math.max(maxX, x + dx);
      maxY = Math.max(maxY, y + dy);
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, element.type === 'arrow' ? x : x + w);
    maxY = Math.max(maxY, element.type === 'arrow' ? y : y + h);
  }
  return count ? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY } : null;
}

export function translateElements(elements, dx, dy) {
  if (!dx && !dy) return elements;
  return asArray(elements).map((element) =>
    element && typeof element === "object"
      ? { ...element, x: Number(element.x) + dx, y: Number(element.y) + dy }
      : element,
  );
}

/**
 * Append a spec to an existing scene without touching its appState/files.
 * Auto placement puts the new content to the right of what is already there.
 */
export function appendToScene(scene, spec, opts = {}) {
  const base = scene && typeof scene === "object" ? scene : {};
  const elements = asArray(base.elements);
  const added = specToElements(spec);
  if (!added.length) {
    return { scene: { ...base, elements }, added: 0, elements: [] };
  }
  let placed = added;
  if (opts.place !== "exact") {
    const existing = sceneBounds(elements);
    const incoming = sceneBounds(added);
    if (existing && incoming) {
      placed = translateElements(added, existing.maxX + 90 - incoming.minX, existing.minY - incoming.minY);
    }
  }
  return {
    scene: { ...base, elements: [...elements, ...placed] },
    added: placed.length,
    elements: placed,
  };
}
