const node = (id, label, lane, kind = "step", subtitle) => ({ id, label, lane, kind, subtitle });
const edge = (from, to, label, style) => ({ from, to, label, style });
export const partner = {
  title: "Order settlement",
  lanes: [
    { id: "wealth", label: "Partner A", subtitle: "Wealth App" },
    { id: "rail", label: "Partner B", subtitle: "Tokenization & Clearing" },
  ],
  nodes: [
    node("submit", "Submit order", "wealth", "step", "Investment amount"),
    node("check", "Validate order", "rail", "system"),
    node("valid", "Valid?", "rail", "decision"),
    node("fix", "Correct order", "wealth", "step", "Review reason"),
    node("issue", "Tokenize", "rail"),
    node("clear", "Clear trade", "rail"),
    node("update", "Update holdings", "wealth"),
  ],
  edges: [
    edge("submit", "check", "POST /orders", "sync"),
    edge("check", "valid"),
    edge("valid", "issue", "Yes"),
    edge("valid", "fix", "Rejected", "error"),
    edge("fix", "submit", "Retry"),
    edge("issue", "clear"),
    edge("clear", "update", "Settled webhook", "async"),
  ],
};
const chain = (count) => ({
  nodes: Array.from({ length: count }, (_, i) =>
    node(
      "n" + i,
      [
        "Open app",
        "Sign in",
        "Verify identity",
        "Choose account",
        "Review terms",
        "Fund account",
        "Select asset",
        "Submit order",
        "Confirm trade",
        "View holdings",
      ][i]
    )
  ),
  edges: Array.from({ length: count - 1 }, (_, i) => edge("n" + i, "n" + (i + 1))),
});
export const fixtures = {
  simple: chain(4),
  onboarding: chain(10),
  approval: {
    ...chain(4),
    edges: [...chain(4).edges, edge("n2", "n0", "Retry", "error"), edge("n0", "n3", "Skip")],
  },
  branch: {
    nodes: [
      node("a", "Ready?", undefined, "decision"),
      node("b", "Review"),
      node("c", "Approve"),
      node("d", "Publish"),
      node("e", "Correct"),
      node("f", "Finish"),
    ],
    edges: [
      edge("a", "b", "No"),
      edge("a", "c", "Yes"),
      edge("b", "e"),
      edge("c", "d"),
      edge("e", "f"),
      edge("d", "f"),
    ],
  },
  partner,
  // Captured from the local model for the partner prompt. Includes the
  // extra rejection step and two asynchronous notifications.
  webhook: {
    title: "Order Tokenization and Clearing",
    layout: "auto",
    lanes: [
      { id: "a", label: "Partner A", subtitle: "Wealth App" },
      { id: "b", label: "Partner B", subtitle: "Tokenization and Clearing Rail" },
    ],
    nodes: [
      { id: "submit", label: "Submit order", lane: "a", kind: "step" },
      { id: "validate", label: "Validate eligibility", lane: "b", kind: "system" },
      { id: "eligible", label: "Eligible?", lane: "b", kind: "decision" },
      { id: "tokenize", label: "Tokenize order", lane: "b", kind: "system" },
      { id: "clear", label: "Clear order", lane: "b", kind: "system" },
      { id: "webhook", label: "Send settlement webhook", lane: "b", kind: "system" },
      { id: "update", label: "Update holdings", lane: "a", kind: "step" },
      { id: "reject", label: "Reject order", lane: "b", kind: "system" },
      { id: "correct", label: "Correct and retry", lane: "a", kind: "step" },
    ],
    edges: [
      { from: "submit", to: "validate", label: "Order via API", style: "sync" },
      { from: "validate", to: "eligible", style: "sync" },
      { from: "eligible", to: "tokenize", label: "Yes", style: "sync" },
      { from: "tokenize", to: "clear", style: "sync" },
      { from: "clear", to: "webhook", label: "Settlement", style: "async" },
      { from: "webhook", to: "update", label: "Webhook", style: "async" },
      { from: "eligible", to: "reject", label: "No", style: "error" },
      { from: "reject", to: "correct", label: "Return", style: "error" },
      { from: "correct", to: "submit", label: "Retry", style: "sync" },
    ],
  },
  opposing: {
    lanes: partner.lanes,
    nodes: partner.nodes.slice(0, 2),
    edges: [partner.edges[0], edge("check", "submit", "Order status", "async")],
  },
  settlement: {
    lanes: [...partner.lanes, { id: "bank", label: "Bank" }, { id: "chain", label: "Chain" }],
    nodes: [
      ...partner.nodes.slice(0, 2),
      node("cash", "Reserve funds", "bank"),
      node("mint", "Mint asset", "chain"),
      ...partner.nodes.slice(-2),
    ],
    edges: [
      partner.edges[0],
      edge("check", "cash", "Reserve"),
      edge("cash", "mint", "Confirmed", "async"),
      edge("mint", "clear", "Receipt", "async"),
      partner.edges.at(-1),
    ],
  },
  loop: { nodes: [node("one", "Reconcile")], edges: [edge("one", "one", "Retry", "error")] },
};
