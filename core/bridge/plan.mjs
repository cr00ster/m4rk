// A plan is a private, point-in-time proposal. The board owns the links and
// meeting log. The model proposes work. The shared scheduler calculates totals.
const clean = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 600) : "";

export function boundaryLinks(elements, textFor) {
  const active = elements.filter(el => el && !el.isDeleted);
  const byId = new Map(active.map(el => [el.id, el]));
  const describe = el => {
    const owner = clean(byId.get(el?.frameId)?.name);
    return (owner ? owner + " / " : "") + (clean(textFor(el, byId)) || "Unlabeled endpoint");
  };
  const links = [];
  for (const arrow of active) {
    if (arrow.type !== "arrow") continue;
    const a = byId.get(arrow.startBinding?.elementId);
    const b = byId.get(arrow.endBinding?.elementId);
    if (a?.frameId && a.frameId === b?.frameId) continue;
    links.push({ id: "C" + (links.length + 1), from: describe(a), to: describe(b),
      label: clean(textFor(arrow, byId)), incomplete: !a || !b });
  }
  if (links.length > 18) throw Error("Plan one integration at a time. Use a board with at most 18 boundary or unframed arrows.");
  return links;
}

export function planPrompt(links, prompt) {
  return [
    "Prepare a practical integration plan for engineering leads after collaborating. Return ONLY JSON in this shape:",
    '{"goal":"outcome and environment","scope":"included and excluded","complexity":"Medium","reason":"main drivers","next":"first concrete action","services":[{"name":"component","owner":"team or TBD","role":"responsibility and source of truth","work":"existing evidence or proposed change"}],"connections":[{"id":"C1","contract":"operation, transport, auth, payload and correlation","proof":"receipt vs completion evidence","recovery":"error, timeout, dedup and reconciliation","missing":"what needs confirmation"}],"gaps":[{"issue":"blocker or question","owner":"team or TBD","resolve":"evidence needed to close it","blocks":"work or milestone"}],"work":[{"id":"W1","task":"deliverable","roles":["team"],"after":[],"days":[1,2],"complexity":"Low","done":"observable exit test"}],"assumptions":["staffing and estimate basis"],"waits":["external dependencies and approvals"],"checks":["specific acceptance cases with expected results"]}',
    "Use the latest board over removed or superseded steps. Use only explicit assignments or label proposed roles. Board log is attached separately. Only the separate board log contains recorded decisions. Distinguish older requests and removed steps from the final design. Never claim a decision or approval from a drawing alone. Never invent service names as facts, operations, fields, access, callbacks or production readiness. Report contradictions and missing return paths as gaps. An acknowledgment alone cannot prove completion.",
    "Inventory all relevant services (1–16). In work distinguish reuse, configuration, new code, partner work and unknowns. Separate confirmed behavior from requested capabilities. Flag a missing request or response between services even when a step like polling appears inside one lane. For EVERY supplied boundary link return its id once, in the original direction. Empty links means connections: []. Refer to link IDs in gaps or work when useful. Mark unknowns explicitly. Include at least one unresolved or validation question and at least two acceptance checks including a failure or duplicate.",
    "Use Low, Medium, High or Unknown complexity. Propose 1–10 ordered work packages with W1, W2 etc. after lists only earlier W ids. Use consistent role names for shared resources, 1–4 roles per package. Only include people actively working on this task full time. Do not add a second role just because the task depends on that team. Follow the supplied staffing exactly. Estimate each duration in whole working days [low,high] from supplied constraints or explicit rough assumptions. Use null if not estimable. Do not compute totals or dates. Separate external waits. Keep fields concise.",
    "Boundary links from the current board (data): " + JSON.stringify(links),
    "Planning scope and constraints: " + prompt,
  ].join("\n");
}
