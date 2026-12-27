import { useEffect, useRef, useState } from "react";
import { symbols, validSymbol } from "../../../shared/symbols.mjs";

type Key = keyof typeof symbols;
const keys = Object.keys(symbols) as Key[];
const aliases: Partial<Record<Key, string>> = {
  database: "postgres postgresql mysql sql mongodb db", cache: "redis memcached",
  cluster: "k8s kubernetes", queue: "sqs rabbitmq", stream: "kafka event bus",
  container: "docker pod", api: "gateway", service: "worker backend",
  storage: "s3 bucket blob", model: "llm inference", web: "browser frontend",
  vm: "ec2", identity: "sso oauth idp", balancer: "alb lb", security: "shield",
};
export default function Symbols({ presets, onPlace, onClose, onLibrary }: {
  presets?: {symbol:Key; label:string}[];
  onPlace: (key: Key, name: string) => void;
  onClose: () => void;
  onLibrary: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState("");
  const [favorites, setFavorites] = useState<Key[]>([]);
  const [recent, setRecent] = useState<Key[]>([]);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    const read = (name: string) => {
      try {
        const values = JSON.parse(el.ownerDocument.defaultView?.localStorage.getItem("m4rk:" + name) || "[]");
        return Array.isArray(values) ? values.filter(validSymbol) : [];
      } catch { return []; }
    };
    setFavorites(read("stars"));
    setRecent(read("recent"));
    return () => el.close();
  }, []);

  const remember = (name: string, list: Key[]) => {
    try { dialog.current?.ownerDocument.defaultView?.localStorage.setItem("m4rk:" + name, JSON.stringify(list)); }
    catch { /* Drawing also works with browser storage disabled. */ }
  };
  const query = search.trim().toLowerCase();
  const visible = [...new Set([...favorites, ...recent, ...keys])].filter(key =>
    [key, symbols[key][0], aliases[key]].join(" ").toLowerCase().includes(query));
  const insert = (key: Key, label = String(symbols[key][0])) => {
    remember("recent", [key, ...recent.filter(k => k !== key)].slice(0, 5));
    // Release the modal's focus trap before the editor regains keyboard undo.
    dialog.current?.close();
    onClose();
    onPlace(key, label);
  };
  return <dialog className="m4rk-symbols" ref={dialog} aria-labelledby="symbols-title" onCancel={onClose}>
    <header className="m4rk-modal-head">
      <h2 id="symbols-title">Infrastructure symbols</h2>
      <button className="m4rk-btn ghost" onClick={onClose}>Close</button>
    </header>
    <input className="m4rk-input" aria-label="Search symbols" value={search}
      placeholder="Search by role or technology, e.g. Redis"
      onChange={e => setSearch(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && visible[0]) insert(visible[0]); }} />
    {presets?.length ? <div className="kit-presets">{presets.filter(p=>p.label.toLowerCase().includes(query)).map((p,i)=>
      <button key={i} className="m4rk-btn" onClick={()=>insert(p.symbol,p.label)}>{p.label}</button>)}</div> : null}
    <div className="symbol-grid">
      {visible.map(key => {
        const [name, ...paths] = symbols[key] as [string, ...number[][]];
        const star = favorites.includes(key);
        return <div className="symbol-cell" key={key}>
          <button className="symbol-pick" onClick={() => insert(key)}>
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"
              stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              {paths.map((points,i) => <polyline key={i} points={points.join(" ")} />)}
            </svg>
            {name}
          </button>
          <button className="symbol-star" aria-pressed={star} aria-label={"Favorite " + name} onClick={() => {
            const next = star ? favorites.filter(k => k !== key) : [key, ...favorites];
            setFavorites(next);
            remember("stars", next);
          }}>{star ? "★" : "☆"}</button>
        </div>;
      })}
    </div>
    {!visible.length && <p>No matching symbols.</p>}
    <footer><span>Favorites and recently used appear first.</span>
      <button className="m4rk-btn" onClick={() => { onClose(); onLibrary(); }}>Open library</button>
    </footer>
  </dialog>;
}
