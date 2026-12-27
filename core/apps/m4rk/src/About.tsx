import { useEffect, useRef } from "react";
import { Wordmark } from "./logo";

const credits = [
  ["Excalidraw license", "LICENSE.txt"],
  ["Project credits", "NOTICE.txt"],
  ["Font licenses", "FONT-NOTICES.txt"],
  ["Software licenses", "THIRD-PARTY-NOTICES.txt"],
];

export default function About({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog className="kit-window m4rk-about" ref={ref} aria-labelledby="m4rk-about-title"
      onCancel={onClose} onKeyDown={event => event.stopPropagation()}>
      <header>
        <h2 id="m4rk-about-title">About m4rk</h2>
        <button className="m4rk-btn" onClick={onClose}>Close</button>
      </header>
      <section>
        <div className="kit-identity">
          <img src="/brand-mark.png" alt="" />
          <Wordmark />
        </div>
        <strong>Created by Chris Russell.</strong>
        <p>Supported by the h1ve.</p>
        <p>I built m4rk so teams on both sides of an integration could plan it
          together in real time. My goal was to keep it fast, small, and functional.</p>
        <p>Built on <a href="https://github.com/excalidraw/excalidraw" target="_blank"
          rel="noopener noreferrer">Excalidraw</a>. Thank you to the Excalidraw team
          and contributors for the open-source editor.</p>
        <h3>Credits and licenses</h3>
        <div className="m4rk-licenses">
          {credits.map(([name, file]) => (
            <a key={file} href={`/licenses/${file}`} target="_blank" rel="noopener noreferrer">{name}</a>
          ))}
        </div>
      </section>
    </dialog>
  );
}
