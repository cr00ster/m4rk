import { useEffect, useRef, useState } from "react";
import { api, type AiSettings, type ModelServer, type Provider } from "./api";

const choices: [Provider, string][] = [
  ["local", "Local AI"], ["openai", "OpenAI"], ["openrouter", "OpenRouter"],
  ["custom", "Custom"], ["off", "No AI"],
];
const defaults: Record<Provider, string> = {
  local: "http://127.0.0.1:11434/v1",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  custom: "",
  off: "",
};

export default function ProviderSettings({ settings, localPort, onSave, onClose, onRetry }: {
  settings: AiSettings | null;
  localPort: string;
  onSave: (settings: AiSettings) => void;
  onClose: () => void;
  onRetry: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [provider, setProvider] = useState<Provider>(settings?.provider || "off");
  const [endpoint, setEndpoint] = useState(settings?.endpoint || "");
  const [model, setModel] = useState(settings?.model || "");
  const [key, setKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [servers, setServers] = useState<ModelServer[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [manual, setManual] = useState(false);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const local = provider === "local";
  const cloud = provider === "openai" || provider === "openrouter";
  const saved = settings?.hasKey && provider === settings.provider && endpoint === settings.endpoint;
  const draft = { provider, endpoint, model, key, keepKey: Boolean(saved && !key && !removeKey),
    revision: settings?.revision || "" };

  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  function clearFeedback() {
    setNotice("");
    setError("");
  }

  function selectServer(server: ModelServer, current = "") {
    setEndpoint(server.endpoint);
    setModels(server.models);
    setManual(Boolean(current && !server.models.includes(current)));
    setModel(current || server.models[0] || "");
    if (server.endpoint !== endpoint) {
      setKey("");
      setRemoveKey(false);
    }
    clearFeedback();
  }

  async function perform(label: string, action: () => Promise<void>) {
    clearFeedback();
    setPending(label);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setPending("");
    }
  }

  const scan = () => perform("Scanning…", async () => {
    const { servers: found } = await api.discover();
    setServers(found);
    const selected = found.find((s) => s.endpoint === endpoint);
    if (selected || (found[0] && !model && !key)) selectServer(selected || found[0], model);
    if (!found.length) setNotice("No local servers found. Start a model server and scan again, or enter its address.");
  });

  useEffect(() => {
    if (settings?.admin && local) void scan();
  }, [local, settings?.admin]);

  function choose(next: Provider) {
    const original = next === settings?.provider;
    setProvider(next);
    setEndpoint(original ? settings.endpoint || "" : defaults[next]);
    setModel(original ? settings.model : "");
    setModels([]);
    setManual(false);
    setKey("");
    setRemoveKey(false);
    clearFeedback();
  }

  return (
    <dialog className="m4rk-provider" aria-labelledby="settings-title" ref={modal}
      onCancel={(event) => { event.preventDefault(); if (pending !== "Saving…") onClose(); }}>
      <header className="m4rk-modal-head">
        <h2 id="settings-title">AI settings</h2>
        <button className="m4rk-btn ghost" disabled={pending === "Saving…"} onClick={onClose} aria-label="Close settings">✕</button>
      </header>
      {!settings ? <>
        <p>Cannot read settings from the bridge. Drawing is still available.</p>
        <button className="m4rk-btn" onClick={onRetry}>Retry</button>
      </> : !settings.admin ? <>
        <p>{settings.destination ? <>AI requests send prompts and board context or captured page text to <b>{settings.destination}</b> using {settings.model}.</> : "AI is off."}</p>
        <p>This network view is read-only. If you’re on the computer running m4rk, open local settings in a new tab. Your board will stay open here.</p>
        <a className="m4rk-btn primary" href={`http://localhost:${localPort}/?settings=ai`}
          target="_blank" rel="noopener noreferrer">Open local AI settings ↗</a>
      </> : <>
        <p>These settings apply to everyone using this bridge.</p>
        {settings.invalid && <p role="alert">Saved settings could not be loaded. AI is off until you save a valid configuration.</p>}
        <fieldset disabled={Boolean(pending)}>
          <legend>Provider</legend>
          <div className="provider-choices">
            {choices.map(([id, label]) =>
              <button key={id} aria-pressed={id === provider} onClick={() => id !== provider && choose(id)}>{label}</button>
            )}
          </div>
          {provider === "off" ? (
            <p>Draw, collaborate and export without a model. Saving removes any stored provider and API key from this configuration.</p>
          ) : <>
            {local && <div className="provider-row">
              {servers.length ? (
                <select className="m4rk-input" aria-label="Detected servers" value={servers.find(s => s.endpoint === endpoint)?.endpoint || ""}
                  onChange={(e) => selectServer(servers.find(s => s.endpoint === e.target.value)!)}>
                  <option value="" disabled>Choose a detected server</option>
                  {servers.map((server) => <option key={server.endpoint} value={server.endpoint}>
                    {server.name} · {server.models.length} models
                  </option>)}
                </select>
              ) : <span>Checks Ollama, LM Studio and port 8000 on this computer.</span>}
              <button className="m4rk-btn" onClick={scan}>Scan again</button>
            </div>}
            {!cloud && <label>Server URL
              <input type="url" className="m4rk-input" placeholder="https://your-server.example/v1"
                value={endpoint} spellCheck={false} onChange={(e) => {
                  setEndpoint(e.target.value); setModels([]); setKey(""); clearFeedback();
                }} />
            </label>}
            <label>API key{!cloud && " (optional)"}
              <input type="password" className="m4rk-input" autoComplete="off" disabled={removeKey}
                placeholder={saved && !removeKey ? "Saved on bridge · leave blank to keep" : "Stored on this computer"}
                value={key} onChange={(e) => { setKey(e.target.value); setModels([]); clearFeedback(); }} />
            </label>
            {(cloud || key || saved) && <p className="provider-key-hint">
              The bridge stores this key in an owner-only plaintext file. Everyone with bridge access can use this model.
            </p>}
            {saved && !cloud && <label className="provider-remove">
              <input type="checkbox" checked={removeKey} onChange={(e) => {
                setRemoveKey(e.target.checked); setKey(""); clearFeedback();
              }} /> Remove saved key
            </label>}
            <div className="provider-model">
              <label htmlFor="provider-model">Model ID</label>
              <div className="provider-row">
                {models.length > 0 && !manual ? (
                  <select className="m4rk-input" id="provider-model" value={model} onChange={(e) => {
                    setModel(e.target.value); setManual(!e.target.value); clearFeedback();
                  }}>
                    {models.map(id => <option key={id} value={id}>{id}</option>)}
                    <option value="">Enter another model…</option>
                  </select>
                ) : <input className="m4rk-input" id="provider-model" value={model}
                  placeholder="Enter a model ID" spellCheck={false}
                  onChange={(e) => { setModel(e.target.value); clearFeedback(); }} />}
                <button className="m4rk-btn" onClick={() => perform("Loading…", async () => {
                  const { models: ids } = await api.models(draft);
                  setModels(ids);
                  setManual(false);
                  if (ids.length && !ids.includes(model)) setModel(ids[0]);
                  setNotice(ids.length ? "Choose a model from the Model ID field." : "No models available. Enter an ID manually.");
                })}>List models</button>
              </div>
            </div>
            <div className="provider-privacy">
              <b>AI destination</b> {endpoint || "Enter a server URL"}
              <p>AI actions send prompts and board context or captured page text. The test sends a sample flow only. Providers may forward requests or charge for use.</p>
            </div>
          </>}
          <div role="status" className={error ? "provider-error" : "provider-notice"}>{pending || error || notice}</div>
          <footer className="provider-row">
            {provider !== "off" && <button className="m4rk-btn" onClick={() => perform("Testing diagram…", async () => {
              const result = await api.testProvider(draft);
              const time = result.ms < 1000 ? result.ms + " ms" : (result.ms / 1000).toFixed(1) + " s";
              const arrows = result.edges === 1 ? "1 arrow" : result.edges + " arrows";
              setNotice("Diagram verified · " + result.nodes + " nodes · " + arrows + " · " + time);
            })}>Test connection</button>}
            <button className="m4rk-btn primary" onClick={() => perform("Saving…", async () => {
              onSave(await api.saveProvider(draft));
            })}>Save settings</button>
          </footer>
        </fieldset>
      </>}
    </dialog>
  );
}
