import { useEffect, useRef, useState } from "react";
import type { Spec } from "./api";
import type { symbols } from "../../../shared/symbols.mjs";

export type Workspace = {
  name: string;
  accent: string;
  logo: string;
  profile: string;
  guidance: string;
  planning: string;
  ready: boolean;
  revision: string;
  templates: Spec[];
  presets: {label: string; symbol: keyof typeof symbols}[];
  documents: {folder: string; name: string; text: string}[];
  warnings: string[];
};

export async function workspaceRequest(value?: Workspace): Promise<Workspace> {
  const response = await fetch("/api/workspace", {
    method: value ? "POST" : "GET",
    headers: { "x-m4rk-settings":"1", "content-type":"application/json" },
    body: value ? JSON.stringify({
      name:value.name, accent:value.accent, logo:value.logo, profile:value.profile,
      guidance:value.guidance, planning:value.planning, revision:value.revision,
    }) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Could not load workspace.");
  return data;
}

const tabs = ["Identity", "AI context", "Library"];
export default function WorkspaceDialog({ initial, save, onClose, download }: {
  initial: Workspace;
  save: (value:Workspace, action?: Spec | "ai") => void;
  onClose: () => void;
  download: (file:Blob,name:string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initial);
  const [step,setStep] = useState(0);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const change = (fields:Partial<Workspace>) => { setDraft(prev=>({...prev,...fields})); setError(""); };
  useEffect(()=>{
    const el = ref.current!;
    el.showModal();
    nameInput.current?.focus();
    return () => el.close();
  },[]);
  const finish = async (action?: Spec | "ai") => {
    if (busy) return;
    setBusy(true);
    try { save(await workspaceRequest(draft), action); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save workspace."); setBusy(false); }
  };
  const profile = (field:"profile"|"planning"|"guidance",label:string,folder:string,hint:string) =>
    <div><label>{label}
      <textarea className="m4rk-input" rows={field==="profile"?4:2} maxLength={field==="profile"?16000:3000}
        value={draft[field]} placeholder={hint} onChange={e=>change({[field]:e.target.value})} /></label>
      {draft.documents.filter(d=>d.folder===folder).map(d=>
        <button key={d.name} className="m4rk-btn tiny" onClick={()=>change({[field]:d.text})}>Use {d.name}</button>)}
    </div>;
  return <dialog ref={ref} className="kit-window" aria-label="Workspace setup"
    onCancel={onClose} onKeyDown={e=>e.stopPropagation()}>
    <header>
      <div><small>{initial.ready ? "WORKSPACE" : "WELCOME TO M4RK"}</small>
      <h2>{initial.ready ? "Workspace settings" : "Make this workspace yours"}</h2></div>
      <button className="m4rk-btn" onClick={onClose} disabled={busy}>Close</button>
    </header>
    <nav>{tabs.map((tab,i)=><button key={tab} aria-pressed={i===step}
      onClick={()=>setStep(i)}>{i+1} · {tab}</button>)}</nav>
    <section>
      {step===0 && <>
        <div className="kit-identity" style={{borderColor:draft.accent}}>
          <img src={draft.logo || "/brand-mark.png"} alt="Logo preview"/><strong>{draft.name || "m4rk"}</strong>
        </div>
        <label>Workspace name<input ref={nameInput} className="m4rk-input" value={draft.name} maxLength={32}
          onChange={e=>change({name:e.target.value})} /></label>
        <div className="kit-row">
          <label>Accent<input type="color" value={draft.accent} onChange={e=>change({accent:e.target.value})} /></label>
          <label>Local logo · PNG, JPEG or WebP
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{
              const file=e.currentTarget.files?.[0];
              if (!file) return;
              if (file.size>250000) return setError("Choose a logo under 250 KB.");
              const Reader=ref.current?.ownerDocument.defaultView?.FileReader;
              if (!Reader) return;
              const reader=new Reader();
              reader.onload=()=>change({logo:String(reader.result)});
              reader.onerror=()=>setError("Could not read this image.");
              reader.readAsDataURL(file);
            }}/>
          </label>
          {draft.logo && <button className="m4rk-btn tiny" onClick={()=>change({logo:""})}>Reset logo</button>}
        </div>
        <p>Boards and settings stay in your copy. Drawing, templates and exports work without an AI connection.</p>
      </>}
      {step===1 && <>
        <p>Optional. Use approved, non-sensitive details. Choose <b>Include workspace context</b> in the AI panel to send these details with an individual request.</p>
        {profile("profile","Platform profile","profiles","Services you own, confirmed interfaces, limitations…")}
        {profile("guidance","Prompt preferences","prompts","Preferred terminology, diagram style…")}
        {profile("planning","Integration plan rules","planning","Teams available, complexity criteria and estimates…")}
      </>}
      {step===2 && <>
        <p>Start from a template or add one to your current board. Inserted content is visible to collaborators.</p>
        {draft.templates.map((item,i)=><div className="kit-row" key={i}>
          <b>{item.title}</b><button disabled={busy} className="m4rk-btn" onClick={()=>void finish(item)}>Save &amp; insert</button>
        </div>)}
        <h3>Questionnaires</h3>
        {draft.documents.filter(d=>d.folder==="questionnaires").map(d=>
          <button key={d.name} className="m4rk-btn" onClick={()=>download(new Blob([d.text],{type:"text/markdown"}),d.name)}>Download {d.name}</button>)}
        <p>Edit templates, questionnaires, prompts and symbol presets in <code>custom/</code>. Reload the app after changing files.</p>
        {draft.warnings.length>0 && <p role="alert">Skipped invalid files · {draft.warnings.join(", ")}</p>}
      </>}
    </section>
    {error && <p role="alert" className="plan-warning">{error}</p>}
    <footer>
      <button disabled={busy} className="m4rk-btn" onClick={()=>void finish("ai")}>Save &amp; set up AI</button>
      <button disabled={busy} className="m4rk-btn" onClick={()=>void finish()}>Save &amp; draw</button>
      {step<2 && <button className="m4rk-btn primary" onClick={()=>setStep(step+1)}>Next →</button>}
    </footer>
  </dialog>;
}
