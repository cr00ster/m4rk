// A plan is a private, point-in-time proposal. The board owns the links and
// meeting log. The model proposes work. Only this module computes the schedule.
const clean = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 600) : "";
const need = (value, field) => {
  if (!clean(value)) throw Error("Supply " + field + " or explicitly mark it unknown");
  return clean(value);
};
function rows(values, label, max, min = 1) {
  if (!Array.isArray(values) || values.length < min || values.length > max)
    throw Error("Return " + min + " to " + max + " " + label);
  return values;
}
const level = value => {
  const found = ["Low", "Medium", "High", "Unknown"].find(x => x.toLowerCase() === clean(value).toLowerCase());
  if (!found) throw Error("Use Low, Medium, High or Unknown complexity");
  return found;
};
const range = pair => pair ? pair.join("–") : "Unestimated";

function schedule(values) {
  const work = [];
  const last = new Map();
  let labor = [0, 0];
  for (const item of rows(values, "work packages", 10)) {
    const id = "W" + (work.length + 1);
    if (item?.id !== id) throw Error("Number work in sequence from W1");
    const roles = rows(item.roles, "roles", 4).map(role => need(role, "role"));
    const resources = roles.map(role => role.toLowerCase());
    if (new Set(resources).size !== roles.length) throw Error("Use distinct roles per package");
    const after = rows(item.after, "dependencies", 9, 0);
    if (after.some(dep => !work.some(w => w.id === dep))) throw Error("Depend only on earlier W ids");
    const predecessors = [...new Set([...after, ...resources.map(r => last.get(r)).filter(Boolean)])];
    const days = item.days;
    if (days !== null && (!Array.isArray(days) || days.length !== 2 ||
        !days.every(n => Number.isInteger(n) && n > 0 && n <= 365) || days[0] > days[1]))
      throw Error("Use days [low,high] in positive whole working days or null");
    const parents = work.filter(w => predecessors.includes(w.id));
    const finish = days && parents.every(w => w.finish) ? days.map((n, i) =>
      n + Math.max(0, ...parents.map(w => w.finish[i]))) : null;
    labor = labor && days ? labor.map((n, i) => n + days[i] * roles.length) : null;
    work.push({ id, task: need(item.task, "deliverable"), roles, after, predecessors,
      days, finish, complexity: level(item.complexity), done: need(item.done, "exit test") });
    resources.forEach(r => last.set(r, id));
  }
  const elapsed = labor && [0, 1].map(i => Math.max(...work.map(w => w.finish[i])));
  return { work, labor, elapsed };
}

export function buildPlan(raw, links, records, title) {
  const connections = rows(raw.connections, "connections", links.length, links.length);
  const list = (field, min) => rows(raw[field], field, 16, min).map(value => need(value, field));
  const plan = {
    format: "m4rk.integration-plan.v1", status: "draft", generatedAt: new Date().toISOString(),
    title: clean(title) || "Integration plan", goal: need(raw.goal, "goal"), scope: need(raw.scope, "scope"),
    complexity: level(raw.complexity), reason: need(raw.reason, "complexity drivers"), next: need(raw.next, "next step"),
    services: rows(raw.services, "services", 16).map(s => ({
      name: need(s?.name, "service"), owner: clean(s.owner) || "TBD", role: need(s.role, "responsibility"), work: need(s.work, "service work"),
    })),
    connections: links.map(link => {
      const c = connections.find(x => x?.id === link.id);
      if (!c) throw Error("Missing boundary link " + link.id);
      return { ...link, contract: need(c.contract, "interface"), proof: need(c.proof, "completion evidence"),
        recovery: need(c.recovery, "recovery"), missing: need(c.missing, "confirmation needed") };
    }),
    gaps: rows(raw.gaps, "gaps", 16).map(g => ({ issue: need(g?.issue, "gap"), owner: clean(g.owner) || "TBD",
      resolve: need(g.resolve, "resolution"), blocks: need(g.blocks, "impact") })),
    ...schedule(raw.work), assumptions: list("assumptions", 1), waits: list("waits", 0), checks: list("checks", 2),
    records: records.map(r => ({ kind:r.kind, text:clean(r.text) })),
  };
  if (!links.length || links.some(link => link.incomplete)) plan.gaps.unshift({
    issue: links.length ? "Unbound arrow endpoints" : "No boundary links identified",
    owner:"Board authors", resolve:"Confirm service boundaries and bind the relevant arrows.", blocks:"Interface sign-off",
  });
  return plan;
}

// Escape untrusted single-line values for exported Markdown as well as plain-text rendering.
export function planMarkdown(plan) {
  const md = value => value.replace(/[\\`*_<>\[\]#|~]/g, "\\$&");
  const lines = ["# " + md(plan.title) + " · Integration plan", "",
    "Draft for review · " + plan.generatedAt + " · No access or delivery commitment implied.", "",
    md(plan.goal), md(plan.scope), "", "**Complexity** " + plan.complexity + " — " + md(plan.reason),
    "**Next step** " + md(plan.next), "", "## Delivery estimate",
    plan.elapsed ? "**" + range(plan.elapsed) + " working days** · " + range(plan.labor) + " engineer-days before external waits."
      : "Unestimated work remains. No overall duration or effort is available.",
    "Planning scenario only. Each role has one available engineer. Shared roles run sequentially. Independent teams can work in parallel.",
    ...(plan.adjustedAt ? ["- Staffing or estimates edited on " + plan.adjustedAt + ". The work packages below override earlier staffing and duration assumptions."] : []),
    ...plan.assumptions.map(a => "- " + md(a)),
    ...plan.waits.map(w => "- External wait — " + md(w)), "", "## Gaps and prerequisites"];
  for (const g of plan.gaps) lines.push("- **" + md(g.issue) + "** · " + md(g.owner) + " · Blocks " + md(g.blocks) + ". " + md(g.resolve));
  lines.push("", "## Services and responsibilities");
  for (const s of plan.services) lines.push("- **" + md(s.name) + "** · " + md(s.owner) + " — " + md(s.role) + " · " + md(s.work));
  lines.push("", "## Connections to verify");
  if (!plan.connections.length) lines.push("No boundary arrows available.");
  for (const c of plan.connections) lines.push("", "### " + c.id + " · " + md(c.from) + " → " + md(c.to) + (c.label ? " · " + md(c.label) : ""),
    "- **Contract** " + md(c.contract), "- **Completion** " + md(c.proof), "- **Recovery** " + md(c.recovery), "- **Open** " + md(c.missing));
  lines.push("", "## Implementation sequence");
  for (const w of plan.work) lines.push("", "### " + w.id + " · " + md(w.task),
    "- " + w.roles.map(md).join(" + ") + " · " + w.complexity + " complexity · " + (w.days ? range(w.days) + " working days" : "Unestimated"),
    "- " + (w.predecessors.length ? "After " + w.predecessors.join(", ") : "Can start once prerequisites clear") +
    (w.finish ? " · Finish by working day " + range(w.finish) : ""), "- **Done when** " + md(w.done));
  lines.push("", "## Acceptance checks", ...plan.checks.map(c => "- " + md(c)), "", "## Recorded decisions and actions",
    ...plan.records.map(r => "- " + md(r.text)));
  if (!plan.records.length) lines.push("No decisions or actions recorded on the board.");
  return lines.join("\n");
}

export function adjustEstimate(plan, work) {
  const updated = { ...plan, ...schedule(work), adjustedAt: new Date().toISOString() };
  return { plan: updated, text: planMarkdown(updated) };
}
