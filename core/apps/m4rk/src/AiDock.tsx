import { useEffect, useMemo, useRef, useState } from "react";
import { adjustEstimate } from "../../../shared/estimate.mjs";
import { copyText } from "./clipboard";
import type { AiSettings, AiTask, Design, IntegrationPlan, RecordDraft, Spec } from "./api";

export type LogItem = {
  kind: "user" | "ai" | "error";
  text: string;
  spec?: Spec;
  summary?: string;
  task?: string;
  image?: string;
  applied?: boolean;
  items?: RecordDraft[];
  designs?: Design[];
  before?: any[];
  plan?: IntegrationPlan;
  planSource?: string;
  planPrompt?: string;
};

type Mode = AiTask | "markup";

const CHIPS: { task: Mode; label: string; hint: string }[] = [
  { task: "flow", label: "Flow", hint: "Draw the steps from app auth to final product." },
  {
    task: "revise",
    label: "Revise",
    hint: "Swap two phases, collapse steps, or select boxes and say how to fix them.",
  },
  { task: "notes", label: "Notes", hint: "Add sticky notes about risks and open questions." },
  { task: "explain", label: "Explain", hint: "What is this board saying? Where is it weak?" },
  { task: "markup", label: "Markup", hint: "Optional focus (e.g. pricing claims or UX gaps)." },
  { task: "ask", label: "Ask", hint: "Ask anything about what is on the canvas." },
];

const MEETING: { task: AiTask; label: string; hint: string }[] = [
  { task: "plan", label: "Integration plan", hint: "Scope, teams, constraints or estimates. Leave blank to use the current board and its log." },
  { task: "summary", label: "Meeting summary", hint: "Optional meeting notes or focus for this recap." },
  { task: "decisions", label: "Decision log", hint: "What was agreed, and why? Include meeting notes here." },
  { task: "actions", label: "Action items", hint: "What’s outstanding? Include names and assignments if known." },
  { task: "review", label: "Architecture review", hint: "Check for failure paths, single points of failure and missing contracts." },
  { task: "compare", label: "Compare designs", hint: "Compare two approaches, e.g. synchronous vs event-driven." },
  { task: "handoff", label: "AI handoff", hint: "Optional constraints for the implementation brief." },
  { task: "selection", label: "Ask about selection", hint: "How do these selected components interact?" },
];

// Keep model output as text. Copy and download retain the original Markdown.
function BriefText({ text }: { text: string }) {
  return <>{text.split(/\r?\n/).map((line, i) => {
    const heading = /^#{1,6}\s+/.test(line);
    const content = line.replace(/^#{1,6}\s+/, "").replace(/^([-*])\s+/, "• ");
    const parts = content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, j) =>
      j % 2 === 0 ? part : part.startsWith("`")
        ? <code key={j}>{part.slice(1, -1)}</code>
        : <strong key={j}>{part.slice(2, -2)}</strong>);
    return heading ? <h4 key={i}>{parts}</h4> : <div key={i}>{parts}</div>;
  })}</>;
}

// The bridge owns these headings. Keep long plans easy to scan in a meeting.
function PlanSections({ text }: { text: string }) {
  const [overview, ...sections] = text.replace(/^# .*\n+/, "").split(/^## /m);
  const display = (value: string) => value.replace(/\\([\\`*_<>\[\]#|~])/g, "$1");
  return <>
    <BriefText text={display(overview.trim())} />
    {sections.map(section => {
      const [heading, ...body] = section.split("\n");
      return <details key={heading} open={heading === "Gaps and prerequisites"}>
        <summary>{heading}</summary>
        <BriefText text={display(body.join("\n").trim())} />
      </details>;
    })}
  </>;
}

function EstimateEditor({ plan, onSave, onCancel }: {
  plan: IntegrationPlan;
  onSave: (update: {plan: IntegrationPlan; text: string}) => void;
  onCancel: () => void;
}) {
  const [rows, setRows] = useState(() => plan.work.map(w => ({
    roles: w.roles.join(", "), low: String(w.days?.[0] ?? ""), high: String(w.days?.[1] ?? ""),
  })));
  const [error, setError] = useState("");
  return <div className="plan-edit">
    <strong>Adjust staffing and working days</strong>
    <p>Separate roles with commas. Repeat the same role name across tasks for the same person.
      Leave both estimates blank for unknown work. Recalculation stays in this tab.</p>
    {rows.map((row, i) => {
      const step = plan.work[i];
      const field = (key: keyof typeof row, label: string) => <label>{label}
        <input className="m4rk-input" aria-label={step.id + " " + label} value={row[key]}
          type={key === "roles" ? "text" : "number"} onChange={e => {
            setRows(rows.map((r, index) => index === i ? { ...r, [key]: e.target.value } : r));
            setError("");
          }} />
      </label>;
      return <div className="plan-row" key={step.id}>
        <div>{step.id} · {step.task}</div>
        {field("roles", "Roles")}{field("low", "Low")}{field("high", "High")}
      </div>;
    })}
    {error && <p role="alert" className="plan-warning">{error}</p>}
    <button className="m4rk-btn" onClick={onCancel}>Cancel</button>{" "}
    <button className="m4rk-btn primary" onClick={() => {
      try {
        onSave(adjustEstimate(plan, rows.map((row, i) => ({
          ...plan.work[i], roles: row.roles.split(",").map(s => s.trim()),
          days: row.low || row.high ? [Number(row.low), Number(row.high)] : null,
        }))));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Check the work estimates.");
      }
    }}>Recalculate</button>
  </div>;
}

function RecordEditor({ decision, draft, onRecord }: {
  decision: boolean;
  draft?: RecordDraft;
  onRecord: (decision: boolean, record: RecordDraft) => void;
}) {
  const [text, setText] = useState(draft?.text || "");
  const [detail, setDetail] = useState(draft?.detail || "");
  const [added, setAdded] = useState(false);
  if (added) return <p className="m4rk-muted">Added to board · {text}</p>;
  const label = decision ? "Decision" : "Action";
  return <div className="m4rk-record">
    <textarea className="m4rk-input" value={text} placeholder={label} rows={2} maxLength={240}
      aria-label={label} onChange={e => setText(e.target.value)} />
    <input className="m4rk-input" value={detail} placeholder={decision ? "Rationale" : "Owner or team"} maxLength={140}
      aria-label={decision ? "Rationale" : "Owner"} onChange={e => setDetail(e.target.value)} />
    <button className="m4rk-btn tiny primary" disabled={!text.trim()} onClick={() => {
      onRecord(decision, { text: text.trim(), detail: detail.trim() });
      if (draft) setAdded(true);
      else { setText(""); setDetail(""); }
    }}>{decision ? "Log decision" : "Add action"} to board</button>
  </div>;
}

export default function AiDock(props: {
  provider: AiSettings | null;
  workspace?: { profile:string; guidance:string; planning:string } | null;
  planSource: string;
  onUpdatePlan: (prior: LogItem, next: LogItem) => void;
  onPlanJson: (plan: IntegrationPlan) => void;
  onSettings: () => void;
  shared: boolean;
  selected: number;
  sessionStart: string;
  records: { id: string; text: string }[];
  onRecord: (decision: boolean, record: RecordDraft) => void;
  onLocate: (id: string) => void;
  onRestart: () => void;
  onPreview: (item: LogItem) => void;
  onDownload: (task: string, text: string) => void;
  open: boolean;
  busy: boolean;
  log: LogItem[];
  boardId: string;
  drawing: boolean;
  hasFlow: boolean;
  autoApply: boolean;
  onToggleAutoApply: () => void;
  onClose: () => void;
  onRun: (task: AiTask, prompt: string, context?:string) => void;
  onMarkup: (url: string, prompt?: string) => void;
  onCancel: () => void;
  onDraw: (spec: Spec, animate: boolean) => void;
  onReplace: (spec: Spec) => void;
  onNote: (text: string) => void;
  onClear: () => void;
  onShare: () => void;
  intent?: { mode: Mode; n: number } | null;
}) {
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<LogItem | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const plan = report?.plan;
  const stale = report?.planSource !== props.planSource;
  useEffect(() => {
    if (plan && !dialog.current?.open) dialog.current?.showModal();
  }, [plan]);
  const [mode, setMode] = useState<Mode>("flow");
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const intentN = props.intent?.n;
  const [include, setInclude] = useState(false);
  useEffect(()=>setInclude(false),[mode, props.provider?.revision, props.workspace]);
  const context = props.workspace && !["selection","markup"].includes(mode)
    ? [props.workspace.profile, props.workspace.guidance, mode==="plan" ? props.workspace.planning : ""].filter(Boolean).join("\n") : "";
  const [prompt, setPrompt] = useState("");
  const [url, setUrl] = useState("");
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!props.intent) return;
    setMode(props.intent.mode);
    const timer = window.setTimeout(() => promptRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [intentN]);

  useEffect(() => {
    const log = logRef.current;
    const last = log?.lastElementChild;
    if (!log || !last) return;
    const top = log.scrollTop + last.getBoundingClientRect().top - log.getBoundingClientRect().top - 10;
    log.scrollTo({ top, behavior: "smooth" });
  }, [props.log.length, props.busy]);

  const placeholder = useMemo(
    () => [...CHIPS, ...MEETING].find((c) => c.task === mode)?.hint || "",
    [mode],
  );

  const designInput = mode === "plan" ? props.log
    .filter(item => item.kind === "user" && (item.task === "flow" || item.task === "revise") && item.text !== item.task)
    .map(item => item.task + " — " + item.text).join("\n") : "";
  const active = props.provider && props.provider.provider !== "off" ? props.provider : null;
  const submit = () => {
    if (!active || props.busy || (mode === "selection" && !props.selected)) return;
    if (mode === "markup") {
      if (!url.trim()) return;
      props.onMarkup(url.trim(), prompt.trim());
      setUrl("");
      setPrompt("");
      return;
    }
    props.onRun(mode, prompt.trim(), include ? context : "");
    setInclude(false);
    setPrompt("");
  };

  return (
    <aside className={`m4rk-dock ${props.open ? "is-open" : ""}`} aria-hidden={!props.open}>
      <div className="m4rk-dock-head">
        <span className="m4rk-dock-title">
          <img className="m4rk-dock-mark" src="/brand-mark.png" alt="" /> m4rk ai
        </span>
        <button className="m4rk-btn ghost provider-link" onClick={props.onSettings} aria-label="AI settings">
          Settings
        </button>
        <button className="m4rk-btn ghost" onClick={props.onShare} title="Copy the agent digest">
          share
        </button>
        <button className="m4rk-btn ghost" onClick={props.onClear} title="Clear the conversation">
          clear
        </button>
        <button className="m4rk-btn ghost close" onClick={props.onClose} aria-label="Close AI panel">
          ✕
        </button>
      </div>

      {!active ? (
        <div className="m4rk-log-empty">
          <p>{props.provider ? "AI is off." : "AI settings unavailable."} You can keep drawing and sharing boards.</p>
          <button className="m4rk-btn" onClick={props.onSettings}>AI settings</button>
        </div>
      ) : <>
      <button className="m4rk-destination" onClick={props.onSettings} title="View AI data destination">
        <strong>{active.model}</strong>
        <span>{mode === "markup" ? "Page text" : mode === "selection" ? "Selection + links" : "Board context"} → {active.destination}</span>
      </button>
      <div className="m4rk-chips">
        {CHIPS.map((c) => (
          <button
            key={c.task}
            className={`m4rk-chip ${mode === c.task ? "active" : ""}`}
            onClick={() => setMode(c.task)}
          >
            {c.label}
          </button>
        ))}
      </div>

      <div className="m4rk-meeting">
        <select className="m4rk-input" aria-label="Meeting tools"
          value={MEETING.some(m => m.task === mode) ? mode : ""}
          onChange={e => setMode(e.target.value as AiTask)}>
          <option value="" disabled>Meeting &amp; architecture tools</option>
          {MEETING.map(m => <option key={m.task} value={m.task}>{m.label}</option>)}
        </select>
        {mode === "plan" && <p className="m4rk-plan-hint">Current board + log · Private draft with services, gaps, complexity and delivery estimates.</p>}
        {designInput && !prompt.includes(designInput) && <button className="m4rk-btn tiny" onClick={() => {
          setPrompt("Earlier requests, superseded by the current design where they differ\n" + designInput + "\n\n" + prompt);
          promptRef.current?.focus();
        }}>Insert my Flow &amp; Revise prompts</button>}
        {mode === "summary" && <div className="meeting-session">
          <span>Board changes since {props.sessionStart}</span>
          <button className="m4rk-btn tiny" onClick={props.onRestart} title="Track changes from now">Reset start</button>
        </div>}
        {(mode === "decisions" || mode === "actions") &&
          <details key={mode}><summary>Add manually</summary>
            <RecordEditor decision={mode === "decisions"} onRecord={props.onRecord} />
          </details>}
        {props.records.length > 0 && <details>
          <summary>Board log ({props.records.length})</summary>
          {props.records.map(r => <button key={r.id} className="record-link"
            onClick={() => props.onLocate(r.id)}>{r.text}</button>)}
        </details>}
      </div>

      <div className="m4rk-log" ref={logRef}>
        {props.log.length === 0 && MEETING.some(m => m.task === mode) && (
          <div className="m4rk-log-empty">{placeholder}
            {mode === "summary" && <p>Tracks net changes in this tab since opening or resetting the board. No audio is recorded.</p>}
            {mode === "handoff" && <p>Download a Markdown brief with architecture, interfaces, decisions, actions and open questions.</p>}
          </div>
        )}
        {props.log.length === 0 && CHIPS.some(m => m.task === mode) && (
          <div className="m4rk-log-empty">
            <p>
              Ask for a <b>Flow</b>, then switch to <b>Revise</b> to swap phases, collapse steps, or
              fix misconceptions in place (<code>⌘Z</code> undoes any edit).
            </p>
            <p className="m4rk-muted">
              Select boxes on the canvas before revising so &ldquo;these two&rdquo; is exact. Every
              save writes <code>boards/&lt;id&gt;.md</code> for your agents.
            </p>
          </div>
        )}
        {props.log.map((item, i) => (
          <div key={i} className={`m4rk-msg ${item.kind}`}>
            {item.plan ? <div className="m4rk-plan-summary">
              <strong>Integration plan · {item.plan.complexity} complexity</strong>
              <p>{item.plan.goal}</p>
              <div>{item.plan.services.length} services · {item.plan.connections.length} links · {item.plan.gaps.length} gaps</div>
              <p>{item.plan.elapsed ? item.plan.elapsed.join("–") + " working days + external waits" : "Estimate pending"}</p>
              {item.planSource !== props.planSource && <p className="plan-warning">Board changed · Refresh this plan</p>}
              <button className="m4rk-btn primary" onClick={() => setReport(item)}>View plan</button>
            </div> : <div className="m4rk-msg-text">
              {item.kind === "ai" && ["summary", "review", "handoff", "selection"].includes(item.task || "")
                ? <BriefText text={item.text} />
                : item.kind === "user" && item.task === item.text
                  ? MEETING.find(m => m.task === item.task)?.label || item.text : item.text}
            </div>}
            {item.image && <img className="m4rk-shot" src={item.image} alt="captured page" />}
            {item.items?.map((draft, index) => <RecordEditor key={index} draft={draft}
              decision={item.task === "decisions"} onRecord={props.onRecord} />)}
            {item.kind === "ai" && !item.plan && (
              <div className="m4rk-msg-actions">
                {(item.designs || (item.spec && !item.applied && ["flow", "revise"].includes(item.task || ""))) &&
                  <button className="m4rk-btn tiny primary" onClick={() => props.onPreview(item)}>
                    {item.designs ? "Compare designs" : "Preview changes"}
                  </button>}
                {["handoff", "summary", "review"].includes(item.task || "") &&
                  <button className="m4rk-btn tiny primary" onClick={() => props.onDownload(item.task!, item.text)}>Download Markdown</button>}
                {item.spec && !props.shared && (item.task === "revise" || (item.task === "flow" && props.hasFlow)) && (
                  <button
                    className="m4rk-btn tiny primary"
                    onClick={() => props.onReplace(item.spec!)}
                    title="Replace the current flow in place (⌘Z to undo)"
                  >
                    {item.applied ? "re-apply" : "apply in place"}
                  </button>
                )}
                {item.spec && (!props.shared || item.task === "notes" || item.task === "markup") && (
                  <>
                    <button
                      className={`m4rk-btn tiny ${item.task !== "revise" && !props.hasFlow ? "primary" : ""}`}
                      onClick={() => props.onDraw(item.spec!, false)}
                    >
                      place new
                    </button>
                    <button className="m4rk-btn tiny" onClick={() => props.onDraw(item.spec!, true)}>
                      animate
                    </button>
                  </>
                )}
                <button
                  className="m4rk-btn tiny"
                  onClick={() => props.onNote(item.text.slice(0, 1400))}
                  title="Add this answer to the canvas as a note"
                >
                  as note
                </button>
                <button className="m4rk-btn tiny" onClick={() => void copyText(item.text)}>
                  copy
                </button>
              </div>
            )}
          </div>
        ))}
        {props.busy && (
          <div className="m4rk-msg ai pending">
            <span className="m4rk-typing">
              <i />
              <i />
              <i />
            </span>
            thinking…
          </div>
        )}
      </div>

      <div className="m4rk-compose">
        {context && <label className="m4rk-toggle" title="One request only. Check again for each new draft.">
          <input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/>
          Include workspace context{mode==="plan" ? " + plan rules" : ""} once
        </label>}
        {mode === "markup" && (
          <input
            className="m4rk-input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="https://example.com/pricing"
            spellCheck={false}
          />
        )}
        <textarea
          ref={promptRef}
          className="m4rk-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          rows={mode === "plan" ? 5 : 3}
        />
        <div className="m4rk-compose-foot">
          {mode === "selection" ? <span className="m4rk-muted">{props.selected ? props.selected + " selected" : "Select objects first"}</span>
            : mode === "flow" || mode === "revise" ? props.shared ? <span className="m4rk-muted">Private preview first</span> :
          <label
            className="m4rk-toggle"
            title="Turn off to preview Flow and Revise privately before applying. ⌘Z undoes a change."
          >
            <input
              type="checkbox"
              checked={props.autoApply}
              onChange={props.onToggleAutoApply}
            />
            <span>auto-apply</span>
          </label> : <span />}
          <div className="m4rk-compose-btns">
            <span className="m4rk-muted">⌘↵</span>
            {props.busy ? (
              <button className="m4rk-btn danger-inline" onClick={props.onCancel}>
                stop
              </button>
            ) : (
              <button className="m4rk-btn primary" disabled={mode === "selection" && !props.selected} onClick={submit}>
                {mode === "markup" ? "capture" : mode === "revise" ? "revise" : mode === "compare" ? "compare" : mode === "plan" ? "Build plan" : "run"}
              </button>
            )}
          </div>
        </div>
      </div>
      </>}
      {plan && report && <dialog className="m4rk-plan" ref={dialog} aria-label="Integration plan"
        onClose={() => { setReport(null); setEditing(false); }} onKeyDown={event => event.stopPropagation()}>
        <header>
          <div><strong>Integration plan</strong> · {plan.title}</div>
          <button className="m4rk-btn" onClick={() => dialog.current?.close()}>Close</button>
        </header>
        {stale && <div className="plan-warning" role="status">Board changed since this draft. Refresh before exporting.</div>}
        <section>
          <div className="plan-metrics">
            <div>Complexity<strong>{plan.complexity}</strong></div>
            <div>Working days¹<strong>{plan.elapsed?.join("–") || "TBD"}</strong></div>
            <div>Engineer-days<strong>{plan.labor?.join("–") || "TBD"}</strong></div>
            <div>Open gaps<strong>{plan.gaps.length}</strong></div>
          </div>
          <small>¹ Illustrative schedule before external waits. Draft visible in this tab. Export before closing.</small>
          {editing ? <EstimateEditor plan={plan} onCancel={() => setEditing(false)} onSave={update => {
            const next = { ...report, ...update };
            props.onUpdatePlan(report, next);
            setReport(next);
            setEditing(false);
          }} /> : <PlanSections text={report.text} />}
        </section>
        {!editing && <footer>
          <button className="m4rk-btn" disabled={stale} onClick={() => setEditing(true)}>Adjust estimate</button>
          <button className="m4rk-btn" disabled={props.busy} onClick={() => {
            dialog.current?.close();
            setMode("plan");
            setPrompt(report.planPrompt || "");
            promptRef.current?.focus();
          }}>Edit inputs</button>
          <button className="m4rk-btn" disabled={props.busy} onClick={() => {
            dialog.current?.close();
            props.onRun("plan", report.planPrompt || "");
          }}>Refresh plan</button>
          <button className="m4rk-btn" disabled={stale} onClick={() => props.onPlanJson(plan)}>Download JSON</button>
          <button className="m4rk-btn primary" disabled={stale}
            onClick={() => props.onDownload("plan", report.text)}>Download Markdown</button>
        </footer>}
      </dialog>}
    </aside>
  );
}
