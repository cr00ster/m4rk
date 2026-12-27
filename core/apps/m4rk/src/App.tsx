import { useCallback, useEffect, useRef, useState } from "react";
import {
  Excalidraw,
  MainMenu,
  convertToExcalidrawElements,
  CaptureUpdateAction,
  serializeAsJSON,
  loadFromBlob,
  getCommonBounds,
} from "@excalidraw/excalidraw";
import { exportScene } from "@excalidraw/excalidraw/scene/export";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { meetingRecords, selectionElements, sessionChanges, sessionSnapshot } from "../../../shared/meeting.mjs";
import DiagramPreview, { type Preview } from "./DiagramPreview";
import { partitionFlowElements, reconcileFlow } from "../../../shared/flow.mjs";
import { meta } from "../../../shared/graph.mjs";
import { convertFlow } from "../../../shared/spec.mjs";
import { api, type AiSettings, type AiTask, type RecordDraft, type BoardMeta, type MeInfo, type SceneFile, type Spec } from "./api";
import { CollabClient, type CollabStatus, type PeerInfo } from "./collab";
import {
  canEncrypt,
  generateRoomKey,
  importRoomKey,
  parseInviteLink,
  randomRoomId,
} from "./crypto";
import { Wordmark } from "./logo";
import About from "./About";
import Symbols from "./Symbols";
import WorkspaceDialog, { workspaceRequest, type Workspace } from "./Workspace";
import { isStroke, type symbols } from "../../../shared/symbols.mjs";
import ProviderSettings from "./ProviderSettings";
import AiDock, { type LogItem } from "./AiDock";
import { copyText } from "./clipboard";

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

type Saved = "new" | "saved" | "saving" | "dirty" | "error";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SCENE_BG = "#ffffff"; // stored canvas colour: dark theme inverts it to near-black
const FLOW_TYPES = new Set(["rectangle", "diamond", "ellipse", "arrow", "stickynote"]);

type Revision = { flowId?: string; ids: string[]; stamp: string; epoch: number };

function renderFlow(api_: ExcalidrawImperativeAPI, spec: Spec, prior: any[] = [], flowId?: string) {
  const { width, height } = api_.getAppState();
  const previous = new Map();
  for (const el of prior) {
    const info = meta(el);
    if (info?.role === "node") previous.set(info.nodeId, { x: el.x, y: el.y, lane: info.laneId });
  }
  return convertFlow(spec, convertToExcalidrawElements, {
    width: Math.max(320, width - 64), height: Math.max(300, height - 184), previous, flowId,
  }) as any[];
}

// Compare the exact editor revision, including changes merged from peers.
function planStamp(elements: readonly any[]) {
  return elements.filter(el => !el.isDeleted && !isStroke(el))
    .map(el => el.id + ":" + el.version + ":" + el.versionNonce).join(",");
}

export default function App() {
  const [boot, setBoot] = useState<{ scene: SceneFile | null; boardId: string; title: string } | null>(
    null,
  );
  const [title, setTitle] = useState("untitled");
  const [boardId, setBoardId] = useState("");
  const [saved, setSaved] = useState<Saved>("new");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [dock, setDock] = useState(true);
  const [provider, setProvider] = useState<AiSettings | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [setup, setSetup] = useState(false);
  const [about, setAbout] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const providerRequest = useRef(0);
  const refreshSettings = useCallback(async (initial = false) => {
    const request = ++providerRequest.current;
    try {
      const next = await api.aiSettings();
      if (request !== providerRequest.current) return;
      setProvider(next);
      if (initial && next.provider === "off") setDock(false);
    } catch {
      if (request === providerRequest.current) setProvider(null);
    }
  }, []);
  const aiEnabled = provider && provider.provider !== "off";
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [showSymbols, setShowSymbols] = useState(false);
  const [laser, setLaser] = useState(false);
  const [selectionCount, setSelectionCount] = useState(0);
  const [records, setRecords] = useState<{id:string; text:string}[]>([]);
  const baseline = useRef(sessionSnapshot([]));
  const [sessionStart, setSessionStart] = useState("");
  const [autoApply, setAutoApply] = useState(true);
  const planWatch = useRef(false);
  const [planVersion, setPlanVersion] = useState("");
  const [log, setLog] = useState<LogItem[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [boardsOpen, setBoardsOpen] = useState(false);
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [boardQuery, setBoardQuery] = useState("");
  const [dockIntent, setDockIntent] = useState<{
    mode: AiTask | "markup";
    n: number;
  } | null>(null);
  const [empty, setEmpty] = useState(true);
  const [hasFlow, setHasFlow] = useState(false);
  const [me, setMe] = useState<MeInfo>({
    email: null,
    name: null,
    relayUrl: "",
    appUrl: "http://127.0.0.1:8471",
  });
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [collabStatus, setCollabStatus] = useState<CollabStatus>("disconnected");
  const [relayRoom, setRelayRoom] = useState<{
    roomId: string;
    keyString: string;
    key: CryptoKey;
  } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [joinInput, setJoinInput] = useState("");
  const [displayName, setDisplayName] = useState(() => {
    try {
      return localStorage.getItem("m4rk:name") || "";
    } catch {
      return "";
    }
  });
  const [welcomeDismissed, setWelcomeDismissed] = useState(() => {
    try {
      return (
        localStorage.getItem("m4rk:welcomeDismissed") === "1" ||
        Boolean(new URLSearchParams(location.search).get("board")) ||
        location.pathname.startsWith("/join/")
      );
    } catch {
      return false;
    }
  });

  const dismissWelcome = useCallback(() => {
    setWelcomeDismissed(true);
    try {
      localStorage.setItem("m4rk:welcomeDismissed", "1");
    } catch {}
  }, []);

  const canvasRef = useRef<HTMLElement | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const saveTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const titleRef = useRef(title);
  const boardIdRef = useRef(boardId);
  const savedAtRef = useRef("");
  const editVersion = useRef(0);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const interactedRef = useRef(false);
  const lastElementsRef = useRef<any[] | null>(null);
  const applyingRemoteRef = useRef(false);
  const persistLock = useRef<Promise<void> | null>(null);
  const renderTimer = useRef<number | null>(null);
  const boardEpoch = useRef(0);
  const revisions = useRef(new WeakMap<Spec, Revision>());
  const aiAbort = useRef<AbortController | null>(null);
  const collabRef = useRef<CollabClient | null>(null);

  titleRef.current = title;
  boardIdRef.current = boardId;

  const updateCanvasFlags = useCallback((els: readonly any[]) => {
    const active = (els || []).filter((e: any) => e && !e.isDeleted);
    if (planWatch.current) setPlanVersion(planStamp(active));
    setEmpty(!active.length);
    if (active.length) dismissWelcome();
    setHasFlow(active.some((e: any) => FLOW_TYPES.has(e.type)));
    // A merged remote scene can already be the editor's last element array.
    // Keep the board log in sync independently of local autosave detection.
    const entries = active.some(el => el.customData?.m4rkRecord) ? meetingRecords(active) : [];
    setRecords(previous => previous.length === entries.length &&
      previous.every((row,i) => row.id === entries[i].id && row.text === entries[i].text) ? previous : entries);
  }, [dismissWelcome]);

  useEffect(() => {
    const doc = canvasRef.current?.ownerDocument;
    if (!workspace || !doc) return;
    doc.title = workspace.name;
    doc.documentElement.style.setProperty("--m4rk-green", workspace.accent);
  }, [workspace, boot]);

  // ---- boot -------------------------------------------------------------
  useEffect(() => {
    api
      .me()
      .then((info) => {
        setMe(info);
        if (info.workspace) void workspaceRequest().then(value => {
          setWorkspace(value);
          if (!value.ready) setSetup(true);
        }).catch(() => flash("Check custom/workspace.json and reload."));
        if (info.name) setDisplayName((cur) => cur || info.name!);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      // Direct E2EE invite URL: /join/<roomId>#<key>
      const invite = parseInviteLink(location.href);
      if (invite && canEncrypt()) {
        try {
          const key = await importRoomKey(invite.keyString);
          setRelayRoom({ roomId: invite.roomId, keyString: invite.keyString, key });
          setTitle(`shared ${invite.roomId.slice(0, 6)}`);
          setBoot({ scene: null, boardId: "", title: `shared ${invite.roomId.slice(0, 6)}` });
          return;
        } catch {
          /* fall through to normal boot */
        }
      }
      const id = new URLSearchParams(location.search).get("board") || "";
      if (!id) {
        setBoot({ scene: null, boardId: "", title: "untitled" });
        return;
      }
      try {
        const { board, scene } = await api.getBoard(id);
        setTitle(board.title);
        setBoardId(board.id);
        savedAtRef.current = board.updated;
        setSaved("saved");
        setBoot({ scene, boardId: board.id, title: board.title });
      } catch {
        setBoot({ scene: null, boardId: "", title: "untitled" });
      }
    })();
  }, []);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const startSession = useCallback((elements: readonly any[]) => {
    baseline.current = sessionSnapshot(elements);
    setSessionStart(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
  }, []);

  const switchSession = useCallback((elements: readonly any[]) => {
    boardEpoch.current += 1;
    // A previous room must never receive the new board or its meeting notes.
    collabRef.current?.close();
    collabRef.current = null;
    setRelayRoom(null);
    aiAbort.current?.abort();
    aiAbort.current = null;
    setBusy(false);
    setPreview(null);
    planWatch.current = false;
    setPlanVersion("");
    setLog([]);
    startSession(elements);
  }, [startSession]);

  // ---- saving -----------------------------------------------------------
  const autoRender = useCallback(async () => {
    renderTimer.current = null;
    const id = boardIdRef.current;
    const api_ = apiRef.current;
    if (!id || !api_ || !api_.getSceneElements().length) return;
    try {
      const blob = (await exportScene({
        type: "png",
        data: {
          elements: api_.getSceneElements(),
          appState: api_.getAppState(),
          files: api_.getFiles(),
        },
      })) as Blob;
      await api.uploadRender(id, await blobToDataURL(blob));
    } catch {
      /* best effort: the PNG button still works */
    }
  }, []);

  const persist = useCallback(async () => {
    const api_ = apiRef.current;
    if (!api_) return;
    if (persistLock.current) return persistLock.current;
    const run = (async () => {
      savingRef.current = true;
      setSaved("saving");
      try {
        let id = boardIdRef.current;
        if (!id) {
          const { board } = await api.createBoard(titleRef.current || "untitled");
          id = board.id;
          boardIdRef.current = id;
          setBoardId(id);
          history.replaceState(null, "", `/?board=${id}`);
        }
        // A slow PUT can outlive the next debounce. Drain newer edits under
        // the same lock so a board switch always waits for the last snapshot.
        for (;;) {
          if (saveTimer.current) window.clearTimeout(saveTimer.current);
          saveTimer.current = null;
          const version = editVersion.current;
          const scene = JSON.parse(
            serializeAsJSON(api_.getSceneElements(), api_.getAppState(), api_.getFiles(), "local"),
          ) as SceneFile;
          const { board } = await api.saveBoard(id, {
            title: titleRef.current || "untitled",
            scene,
          });
          savedAtRef.current = board.updated;
          if (version === editVersion.current) break;
        }
        dirtyRef.current = false;
        setSaved("saved");
        if (renderTimer.current) window.clearTimeout(renderTimer.current);
        renderTimer.current = window.setTimeout(() => void autoRender(), 2000);
      } catch (err: any) {
        dirtyRef.current = true;
        setSaved("error");
        flash(err?.message || "save failed");
      } finally {
        savingRef.current = false;
      }
    })();
    persistLock.current = run.finally(() => {
      persistLock.current = null;
    });
    return persistLock.current;
  }, [flash, autoRender]);

  const flushForSwitch = useCallback(async (epoch: number) => {
    if (epoch !== boardEpoch.current) return false;
    if (dirtyRef.current || persistLock.current) await persist();
    if (dirtyRef.current || epoch !== boardEpoch.current) return false;
    // Capture the outgoing canvas while its id and elements still match.
    if (renderTimer.current) {
      window.clearTimeout(renderTimer.current);
      void autoRender();
    }
    return true;
  }, [autoRender, persist]);

  const scheduleSave = useCallback(() => {
    editVersion.current += 1;
    dirtyRef.current = true;
    setSaved("dirty");
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void persist(), 1000);
  }, [persist]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        void persist();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [persist]);

  useEffect(() => {
    const owner = canvasRef.current?.ownerDocument.defaultView;
    if (!owner) return;
    const url = new URL(owner.location.href);
    if (url.searchParams.get("settings") === "ai") {
      setSettingsOpen(true);
      url.searchParams.delete("settings");
      owner.history.replaceState(owner.history.state, "", url);
    }
    void refreshSettings(true);
    const refresh = () => void refreshSettings();
    owner.addEventListener("focus", refresh);
    return () => owner.removeEventListener("focus", refresh);
  }, [!!boot, refreshSettings]);

  // ---- agent-written boards appear without a reload ---------------------
  const syncBoard = useCallback(async () => {
    const id = boardIdRef.current;
    if (!id || dirtyRef.current || savingRef.current || document.visibilityState !== "visible") {
      return;
    }
    try {
      const previous = savedAtRef.current;
      const { board, scene } = await api.getBoard(id);
      if (previous !== savedAtRef.current || board.updated === previous) return;
      if (dirtyRef.current || savingRef.current || boardIdRef.current !== id) return;
      const api_ = apiRef.current;
      if (!api_) return;
      const files = Object.values(scene.files || {});
      if (files.length) api_.addFiles(files as any);
      applyingRemoteRef.current = true;
      api_.updateScene({
        elements: scene.elements,
        appState: { ...scene.appState, theme },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      lastElementsRef.current = scene.elements;
      window.setTimeout(() => {
        applyingRemoteRef.current = false;
      }, 0);
      savedAtRef.current = board.updated;
      setTitle(board.title);
      updateCanvasFlags(scene.elements || []);
      flash("agent updated this board");
    } catch {
      /* bridge restarting */
    }
  }, [theme, flash, updateCanvasFlags]);

  useEffect(() => {
    if (!boardId) return;
    const events = new EventSource("/api/events");
    events.onmessage = () => void syncBoard();
    const timer = window.setInterval(() => void syncBoard(), 15000);
    return () => {
      events.close();
      window.clearInterval(timer);
    };
  }, [boardId, syncBoard]);

  // ---- real-time collaboration (local/CF Access WS or E2EE relay) --------
  const activeCollabName = me.name || displayName.trim() || "Teammate";

  useEffect(() => {
    if (!boot) return;
    // E2EE peer relay takes precedence when active; otherwise auto-join the
    // board's room on this bridge (/api/ws?board=<id>).
    let wsUrl = "";
    let wsKey: CryptoKey | null = null;
    if (relayRoom && me.relayUrl) {
      wsUrl = `${me.relayUrl.replace(/\/+$/, "")}/ws/${encodeURIComponent(relayRoom.roomId)}`;
      wsKey = relayRoom.key;
    } else if (boardId) {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const q = new URLSearchParams({ board: boardId });
      if (displayName.trim()) q.set("name", displayName.trim());
      wsUrl = `${proto}//${location.host}/api/ws?${q.toString()}`;
    } else {
      collabRef.current?.close();
      collabRef.current = null;
      setPeers([]);
      setCollabStatus("disconnected");
      return;
    }

    const client = new CollabClient({
      url: wsUrl,
      name: activeCollabName,
      key: wsKey,
      getElements: () => apiRef.current?.getSceneElementsIncludingDeleted() || [],
      getFiles: () => apiRef.current?.getFiles() || {},
      onRemoteScene: (elements, files) => {
        const api_ = apiRef.current;
        if (!api_) return;
        const fileList = Object.values(files || {});
        if (fileList.length) api_.addFiles(fileList as any);
        applyingRemoteRef.current = true;
        api_.updateScene({
          elements,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        lastElementsRef.current = elements;
        updateCanvasFlags(elements);
        window.setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 0);
        // When connected to an E2EE peer room, persist a local copy automatically
        // so this teammate's own AI agents can read boards/<id>.md too.
        if (wsKey) {
          interactedRef.current = true;
          scheduleSave();
        }
      },
      onRemotePointer: (clientId, payload) => {
        try {
          apiRef.current?.updateCollaboratorPointer(clientId as any, payload);
        } catch {}
      },
      onPeersChange: (nextPeers) => {
        setPeers(nextPeers);
        const api_ = apiRef.current;
        if (!api_) return;
        const collaborators = new Map<any, any>();
        for (const p of nextPeers) {
          collaborators.set(p.clientId, {
            username: p.name,
            color: { background: p.color, stroke: p.color },
          });
        }
        api_.updateScene({
          appState: { collaborators },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      },
      onStatusChange: setCollabStatus,
    });
    collabRef.current = client;
    return () => {
      client.close();
      if (collabRef.current === client) collabRef.current = null;
    };
  }, [boot, boardId, relayRoom, me.relayUrl, activeCollabName, displayName, updateCanvasFlags, scheduleSave]);

  const startRelayInvite = useCallback(async () => {
    if (!canEncrypt()) {
      flash("E2EE invites require HTTPS or localhost (use the direct link over LAN)");
      return;
    }
    if (!boardIdRef.current) await persist();
    const roomId = randomRoomId();
    const { key, keyString } = await generateRoomKey();
    setRelayRoom({ roomId, keyString, key });
    const base = (me.appUrl || location.origin).replace(/\/+$/, "");
    const link = `${base}/join/${roomId}#${keyString}`;
    const copied = await copyText(link);
    flash(copied ? "E2EE invite link copied" : "E2EE room started");
  }, [flash, me.appUrl, persist]);

  const joinRelayInvite = useCallback(async () => {
    const parsed = parseInviteLink(joinInput);
    if (!parsed) {
      flash("paste a valid m4rk invite link (/join/<room>#<key>)");
      return;
    }
    if (!canEncrypt()) {
      flash("E2EE join requires HTTPS or localhost");
      return;
    }
    try {
      const key = await importRoomKey(parsed.keyString);
      setRelayRoom({ roomId: parsed.roomId, keyString: parsed.keyString, key });
      setJoinInput("");
      setInviteOpen(false);
      dismissWelcome();
      flash("joined E2EE room — syncing live & saving locally");
    } catch {
      flash("invalid invite key");
    }
  }, [joinInput, flash, dismissWelcome]);

  const copyDirectBoardLink = useCallback(async () => {
    if (!boardIdRef.current) await persist();
    const id = boardIdRef.current;
    if (!id) return;
    const base = (me.appUrl || location.origin).replace(/\/+$/, "");
    const link = `${base}/?board=${id}`;
    const ok = await copyText(link);
    flash(ok ? `copied ${link}` : link);
  }, [flash, me.appUrl, persist]);

  // ---- placement & flow editing -----------------------------------------
  const nextAnchor = useCallback(() => {
    const api_ = apiRef.current;
    const els = api_?.getSceneElements() || [];
    if (!els.length) return { x: -260, y: -180 };
    const [, minY, maxX] = getCommonBounds(els);
    return { x: maxX + 90, y: minY };
  }, []);

  const fitCanvas = useCallback((api_: ExcalidrawImperativeAPI, animation = true, target?: any[]) => {
    try {
      const els = target || api_.getSceneElements();
      if (els.length) {
        api_.setViewport({
          target: els,
          fit: "contain",
          animation,
          offsets: { top: els.some((el) => el.type === "frame") ? 120 : 92, bottom: 64, left: 32, right: 32 },
        });
      }
    } catch {}
  }, []);

  const insertElements = useCallback(
    async (elements: any[], opts: { animate?: boolean; epoch?: number } = {}) => {
      const api_ = apiRef.current;
      if (!api_ || !elements.length) return;
      const stale = () => opts.epoch !== undefined && opts.epoch !== boardEpoch.current;
      const commit = () => {
        interactedRef.current = true;
        updateCanvasFlags(api_.getSceneElements());
        scheduleSave();
        fitCanvas(api_, true, elements);
      };
      if (!opts.animate) {
        api_.updateScene({
          elements: [...api_.getSceneElementsIncludingDeleted(), ...elements],
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        commit();
        return;
      }
      setDrawing(true);
      let acc = [...api_.getSceneElementsIncludingDeleted()];
      for (const el of elements) {
        if (stale()) {
          setDrawing(false);
          return;
        }
        acc = [...acc, el];
        api_.updateScene({ elements: acc, captureUpdate: CaptureUpdateAction.NEVER });
        await sleep(el.type === "arrow" ? 55 : 85);
      }
      if (stale()) {
        setDrawing(false);
        return;
      }
      api_.updateScene({ elements: acc, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      setDrawing(false);
      commit();
    },
    [scheduleSave, fitCanvas, updateCanvasFlags],
  );

  const placeSymbol = (symbol: keyof typeof symbols, label: string) => {
    const editor = apiRef.current;
    if (!editor) return;
    dismissWelcome();
    const state = editor.getAppState();
    const parts = renderFlow(editor, { nodes: [{ id: symbol, label, symbol, kind: "system" }] });
    const [left, top, right, bottom] = getCommonBounds(parts);
    const w = right - left, h = bottom - top;
    const cx = state.width / (2 * state.zoom.value) - state.scrollX - w / 2;
    const cy = state.height / (2 * state.zoom.value) - state.scrollY - h / 2;
    const occupied = editor.getSceneElements().filter(e => e.type !== "frame" && e.type !== "arrow");
    let x = cx, y = cy;
    // Prefer a free slot near the viewport center, without changing zoom.
    const offsets = [0, 1, -1, 2, -2, 3, -3];
    let free = false;
    slots: for (const row of offsets) {
      for (const col of offsets) {
        x = cx + col * (w + 32);
        y = cy + row * (h + 28);
        if ((Math.abs(x-cx)+w/2)*state.zoom.value > state.width/2 ||
            (Math.abs(y-cy)+h/2)*state.zoom.value > state.height/2 - 60) continue;
        if (!occupied.some(e => e.x < x+w && e.x+e.width > x && e.y < y+h && e.y+e.height > y)) {
          free = true;
          break slots;
        }
      }
    }
    if (!free) ({x,y} = nextAnchor());
    // Manual components participate in native arrow-connected diagrams.
    // They must not become separate one-node AI flows.
    const placed = parts.map(el => ({
      ...el, x: el.x - left + x, y: el.y - top + y,
      customData: el.type === "rectangle" ? { m4rkSymbol: symbol } :
        el.type === "line" ? { m4rkStroke: true } : undefined,
    }));
    editor.setActiveTool({ type: "selection" });
    editor.updateScene({
      elements: [...editor.getSceneElementsIncludingDeleted(), ...placed],
      appState: {
        selectedElementIds: Object.fromEntries(placed.filter(e => !e.containerId).map(e => [e.id, true])),
        selectedGroupIds: { [placed[0].groupIds[0]]: true },
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    interactedRef.current = true;
    updateCanvasFlags(editor.getSceneElements());
    scheduleSave();
    if (!free) editor.setViewport({ target: placed, animation: true });
    canvasRef.current?.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
  };

  const drawSpec = useCallback(
    async (spec: Spec, animate: boolean) => {
      const api_ = apiRef.current;
      if (!api_) return;
      const elements = renderFlow(api_, spec);
      if (!elements.length) return;
      const [minX, minY] = getCommonBounds(elements as any);
      const anchor = nextAnchor();
      const epoch = boardEpoch.current;
      const placed = elements.map((el) => ({
        ...el,
        x: el.x - minX + anchor.x,
        y: el.y - minY + anchor.y,
      }));
      await insertElements(placed, { animate, epoch });
      flash(`drew ${elements.length} elements`);
    },
    [flash, insertElements, nextAnchor],
  );

  /** Replace the current flow in place as ONE undoable step (⌘Z reverts cleanly). */
  const replaceFlow = useCallback(
    (spec: Spec, summary?: string) => {
      const api_ = apiRef.current;
      if (!api_) return;
      const target = revisions.current.get(spec);
      const selection = Object.keys(api_.getAppState().selectedElementIds);
      const current = partitionFlowElements(api_.getSceneElementsIncludingDeleted(), selection, target);
      if (target && (target.epoch !== boardEpoch.current || current.stamp !== target.stamp)) {
        flash("Diagram changed while revising. Run Revise again to use the latest changes.");
        return false;
      }
      const { flow, keep, flowId } = current;
      if (!flow.length || current.ambiguous) {
        flash("Select one diagram to revise.");
        return false;
      }
      const next = renderFlow(api_, spec, flow, flowId);
      if (!next.length) return false;
      const [oldX, oldY] = getCommonBounds(flow);
      const [newX, newY] = getCommonBounds(next);
      let dx = oldX - newX, dy = oldY - newY;
      // An existing root stays fixed even when a return track extends the bounds.
      for (const node of next) {
        if (meta(node)?.role !== "node") continue;
        const prior = flow.find((el: any) => meta(el)?.nodeId === meta(node).nodeId);
        if (prior) {
          dx = prior.x - node.x;
          dy = prior.y - node.y;
          break;
        }
      }
      const placed = next.map(el => ({ ...el, x: el.x + dx, y: el.y + dy }));
      const updated = reconcileFlow(flow, placed);
      api_.updateScene({
        elements: [...keep, ...updated],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const state = api_.getAppState();
      const [x, y, right, bottom] = getCommonBounds(placed);
      const zoom = state.zoom.value;
      if ((x + state.scrollX) * zoom < 16 || (y + state.scrollY) * zoom < 110 ||
          (right + state.scrollX) * zoom > state.width - 16 || (bottom + state.scrollY) * zoom > state.height - 56) {
        fitCanvas(api_, true, placed);
      }
      interactedRef.current = true;
      updateCanvasFlags(api_.getSceneElements());
      scheduleSave();
      // Return keyboard undo to the editor unless a new prompt is being typed.
      const canvas = canvasRef.current;
      const active = canvas?.ownerDocument.activeElement;
      if (!active?.matches("textarea:not(:placeholder-shown), input")) {
        canvas?.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
      }
      flash(summary ? `${summary} · ⌘Z to undo` : "flow updated in place · ⌘Z to undo");
      return true;
    },
    [flash, fitCanvas, scheduleSave, updateCanvasFlags],
  );

  const addNote = useCallback(
    async (text: string) => {
      await drawSpec({ notes: [{ text }] }, false);
    },
    [drawSpec],
  );

  const logRecord = (decision: boolean, {text, detail}: RecordDraft) => {
    const editor = apiRef.current;
    if (!editor) return;
    const message = decision
      ? "Decision · " + text + "\nWhy · " + (detail || "Not recorded")
      : "Action · " + text + "\nOwner · " + (detail || "Unassigned");
    const elements = renderFlow(editor, { notes: [{
      text: message, color: decision ? "green" : "amber", w: 300,
      h: Math.max(130, 54 + Math.ceil(message.length / 32) * 20),
    }] });
    const [x,y] = getCommonBounds(elements);
    const anchor = nextAnchor();
    void insertElements(elements.map(el => ({
      ...el, x: el.x - x + anchor.x, y: el.y - y + anchor.y,
      ...(el.type !== "text" ? { customData: { ...el.customData, m4rkRecord: decision ? "decision" : "action" } } : {}),
    })));
  };

  const showPreview = useCallback((item: LogItem) => {
    const editor = apiRef.current;
    if (!editor) return;
    if (item.designs) {
      setPreview({ kind: "compare", panels: item.designs.map(({ spec, tradeoff }, i) => ({
        title: (i === 0 ? "A" : "B") + " · " + spec.title, details: tradeoff,
        elements: renderFlow(editor, spec), spec,
      })) });
    } else if (item.spec) {
      const before = item.before || [];
      const flowId = revisions.current.get(item.spec)?.flowId;
      setPreview({ kind: before.length ? "revise" : "flow", panels: [
        ...(before.length ? [{ title: "Current", elements: before }] : []),
        { title: "Proposed", details: item.summary, elements: renderFlow(editor, item.spec, before, flowId), spec: item.spec },
      ] });
    }
  }, []);

  const applyPreview = (specs: Spec[]) => {
    const editor = apiRef.current;
    if (!preview || !editor) return;
    setPreview(null);
    if (preview.kind === "revise") {
      if (!replaceFlow(specs[0])) return;
    } else if (specs.length === 1) {
      void drawSpec(specs[0], false);
      setDockIntent({ mode: "revise", n: Date.now() });
    } else {
      const anchor = nextAnchor();
      const placed = preview.panels.flatMap(({ title, elements }) => {
        const [x,y,right] = getCommonBounds(elements);
        const heading = convertToExcalidrawElements([{
          type: "text", text: title, x: anchor.x, y: anchor.y, fontSize: 22, fontFamily: 2,
        }]);
        const aligned = elements.map(el => ({ ...el, x: el.x - x + anchor.x, y: el.y - y + anchor.y + 86 }));
        anchor.x += right - x + 120;
        return [...heading, ...aligned];
      });
      void insertElements(placed);
    }
    setLog(old => old.map(item => item.spec && specs.includes(item.spec) ? { ...item, applied: true } : item));
  };

  // ---- AI ---------------------------------------------------------------
  const sceneDigest = useCallback(() => {
    const api_ = apiRef.current;
    if (!api_) return { elements: [], selection: [] };
    const appState = api_.getAppState();
    const selected = appState.selectedElementIds || {};
    const els = api_.getSceneElements().filter(e => !e.isDeleted);
    return { elements: els, selection: Object.keys(selected) };
  }, []);

  const cancelAi = useCallback(() => {
    aiAbort.current?.abort();
    aiAbort.current = null;
    setBusy(false);
    flash("cancelled");
  }, [flash]);

  const runAi = useCallback(
    async (task: AiTask, prompt: string, context = "") => {
      if (!provider || provider.provider === "off") return;
      aiAbort.current?.abort();
      const controller = new AbortController();
      aiAbort.current = controller;
      dismissWelcome();
      setBusy(true);
      setLog((l) => [...l, { kind: "user", text: prompt || task, task }]);
      try {
        const epoch = boardEpoch.current;
        const digest = sceneDigest();
        const { selection } = digest;
        const planSource = task === "plan" ? titleRef.current + "|" + planStamp(digest.elements) : undefined;
        if (task === "plan") {
          planWatch.current = true;
          setPlanVersion(planStamp(digest.elements));
        }
        const current = task === "revise"
          ? partitionFlowElements(apiRef.current?.getSceneElements() || [], selection)
          : null;
        if (current && (current.ambiguous || !current.flow.length)) {
          throw new Error("Select one diagram to revise.");
        }
        const elements = task === "selection"
          ? selectionElements(digest.elements, selection)
          : current?.flow || digest.elements;
        if (task === "selection" && !elements.length) throw new Error("Select objects to ask about.");
        const changes = ["summary", "decisions", "actions", "handoff", "plan"].includes(task)
          ? sessionChanges(baseline.current, digest.elements) : undefined;
        const result = await api.ai(
          {
            task,
            providerRevision: provider.revision,
            prompt: context ? prompt + "\n\nWorkspace context supplied by the user\n" + context : prompt,
            scene: { elements: elements.filter((el: any) => !isStroke(el)), selection, title: task === "selection" ? undefined : titleRef.current },
            changes,
            selection,
            boardId: boardIdRef.current,
          },
          controller.signal,
        );
        if (epoch !== boardEpoch.current || controller.signal.aborted) return;
        if (current && result.spec) {
          const { flowId, ids, stamp } = current;
          revisions.current.set(result.spec, { flowId, ids, stamp, epoch });
        }
        if (current && result.spec && partitionFlowElements(
          apiRef.current?.getSceneElementsIncludingDeleted() || [], [], current
        ).stamp !== current.stamp) {
          flash("Diagram changed while revising. Run Revise again to use the latest changes.");
          return;
        }
        const shared = peers.length || relayRoom || collabRef.current?.hasPeers;
        const applied = Boolean(!shared && autoApply && result.ok && result.spec &&
          (task === "flow" || (task === "revise" && replaceFlow(result.spec, result.summary))));
        const item: LogItem = {
          kind: result.ok ? "ai" : "error",
          text: result.text || result.error || "no answer",
          spec: result.spec, summary: result.summary, task, applied, items: result.items, designs: result.designs,
          before: current?.flow,
          plan: result.plan, planSource, planPrompt: task === "plan" ? prompt : undefined,
        };
        setLog((l) => [...l, item]);
        if (!applied && (item.designs || (item.spec && (task === "flow" || task === "revise"))))
          showPreview(item);
        if (applied && result.spec && task === "flow") {
          await drawSpec(result.spec, false);
          setDockIntent({ mode: "revise", n: Date.now() });
        }
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          void refreshSettings();
          setLog((l) => [...l, { kind: "error", text: err?.message || "AI unavailable" }]);
        }
      } finally {
        if (aiAbort.current === controller) {
          aiAbort.current = null;
          setBusy(false);
        }
      }
    },
    [sceneDigest, autoApply, replaceFlow, drawSpec, provider, refreshSettings, peers.length, relayRoom, showPreview, flash],
  );

  const runMarkup = useCallback(
    async (url: string, prompt = "") => {
      if (!provider || provider.provider === "off") return;
      aiAbort.current?.abort();
      const controller = new AbortController();
      aiAbort.current = controller;
      dismissWelcome();
      setBusy(true);
      setLog((l) => [...l, { kind: "user", text: `mark up ${url}${prompt ? ` — ${prompt}` : ""}` }]);
      try {
        const result = await api.markup({ url, prompt, providerRevision: provider.revision }, controller.signal);
        if (!result.ok) throw new Error(result.error || "markup failed");
        setLog((l) => [
          ...l,
          { kind: "ai", text: result.text || "", spec: result.spec, task: "markup", image: result.image },
        ]);
        if (result.image) {
          const img = new Image();
          const loaded = new Promise<{ w: number; h: number }>((resolve, reject) => {
            img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = reject;
            img.src = result.image!;
          });
          const { w, h } = await loaded;
          const api_ = apiRef.current;
          if (api_) {
            const fileId = `m4rk-${Date.now()}`;
            api_.addFiles([{ id: fileId, mimeType: "image/png", dataURL: result.image, created: Date.now() } as any]);
            const anchor = nextAnchor();
            const scale = Math.min(1, 900 / w);
            const element = {
              id: fileId,
              type: "image",
              x: anchor.x,
              y: anchor.y,
              width: w * scale,
              height: h * scale,
              angle: 0,
              strokeColor: "transparent",
              backgroundColor: "transparent",
              fillStyle: "solid",
              strokeWidth: 1,
              strokeStyle: "solid",
              roughness: 0,
              opacity: 100,
              groupIds: [],
              frameId: null,
              roundness: null,
              seed: Math.floor(Math.random() * 1e9),
              version: 1,
              versionNonce: Math.floor(Math.random() * 1e9),
              isDeleted: false,
              boundElements: null,
              updated: Date.now(),
              link: result.url || null,
              locked: false,
              fileId,
              status: "saved",
              scale: [1, 1],
              crop: null,
            };
            await insertElements([element], { animate: false });
            flash("page captured — click place new for annotations");
          }
        }
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          void refreshSettings();
          setLog((l) => [...l, { kind: "error", text: err?.message || "markup failed" }]);
        }
      } finally {
        if (aiAbort.current === controller) aiAbort.current = null;
        setBusy(false);
      }
    },
    [flash, insertElements, nextAnchor, provider, refreshSettings],
  );

  // ---- export -----------------------------------------------------------
  const download = (blob: Blob, name: string) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const exportPNG = useCallback(async () => {
    const api_ = apiRef.current;
    if (!api_) return;
    try {
      const data = {
        elements: api_.getSceneElements(),
        appState: api_.getAppState(),
        files: api_.getFiles(),
      };
      const blob = (await exportScene({ type: "png", data, config: { scale: 2 } })) as Blob;
      download(blob, `${titleRef.current || "m4rk"}.png`);
      if (boardIdRef.current) {
        await api.uploadRender(boardIdRef.current, await blobToDataURL(blob));
        flash("PNG exported and shared to the board folder");
      } else {
        flash("PNG downloaded");
      }
    } catch {
      flash("PNG export failed");
    }
  }, [flash]);

  const exportSVG = useCallback(async () => {
    const api_ = apiRef.current;
    if (!api_) return;
    try {
      const data = {
        elements: api_.getSceneElements(),
        appState: api_.getAppState(),
        files: api_.getFiles(),
      };
      const svg = (await exportScene({ type: "svg", data })) as SVGSVGElement;
      const text = new XMLSerializer().serializeToString(svg);
      download(new Blob([text], { type: "image/svg+xml" }), `${titleRef.current || "m4rk"}.svg`);
    } catch {
      flash("SVG export failed");
    }
  }, [flash]);

  const exportFile = useCallback(() => {
    const api_ = apiRef.current;
    if (!api_) return;
    const json = serializeAsJSON(api_.getSceneElements(), api_.getAppState(), api_.getFiles(), "local");
    download(new Blob([json], { type: "application/json" }), `${titleRef.current || "m4rk"}.m4rk`);
  }, []);

  const openFile = useCallback(
    async (file: File) => {
      const api_ = apiRef.current;
      if (!api_) return;
      try {
        const epoch = boardEpoch.current;
        const data = await loadFromBlob(file, null, null);
        if (!(await flushForSwitch(epoch))) return;
        switchSession(data.elements || []);
        const files = Object.values(data.files || {});
        if (files.length) api_.addFiles(files as any);
        boardIdRef.current = "";
        setBoardId("");
        savedAtRef.current = "";
        setSaved("new");
        history.replaceState(null, "", "/");
        api_.updateScene({
          elements: data.elements,
          appState: data.appState || {},
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        updateCanvasFlags(data.elements || []);
        setTitle(file.name.replace(/\.(m4rk|excalidraw)$/i, ""));
        interactedRef.current = true;
        scheduleSave();
      } catch (err: any) {
        flash(err?.message || "could not open that file");
      }
    },
    [flash, flushForSwitch, scheduleSave, switchSession, updateCanvasFlags],
  );

  const shareWithAgents = useCallback(async () => {
    if (!boardIdRef.current || dirtyRef.current || persistLock.current) await persist();
    if (dirtyRef.current) return;
    const id = boardIdRef.current;
    if (!id) return;
    let text: string;
    try {
      text = await api.digest(id);
    } catch {
      flash("could not read the digest — is the bridge up?");
      return;
    }
    const copied = await copyText(text);
    flash(
      copied
        ? `agent digest copied — file: boards/${id}.md`
        : `digest ready at boards/${id}.md`,
    );
  }, [flash, persist]);

  const openBoards = useCallback(async () => {
    try {
      const { boards } = await api.listBoards();
      setBoards(boards);
      setBoardsOpen(true);
    } catch {
      flash("cannot reach the m4rk bridge");
    }
  }, [flash]);

  const deleteBoard = useCallback(
    async (id: string) => {
      if (!window.confirm(`delete ${id}? the .m4rk, .md and .png are removed`)) return;
      try {
        await api.deleteBoard(id);
        setBoards((list) => list.filter((b) => b.id !== id));
        if (boardIdRef.current === id) {
          boardIdRef.current = "";
          location.href = "/";
          return;
        }
        flash("board deleted");
      } catch {
        flash("could not delete that board");
      }
    },
    [flash],
  );

  const copyBoardPath = useCallback(
    async (id: string) => {
      const text = `boards/${id}.md`;
      const ok = await copyText(text);
      flash(ok ? `copied ${text}` : text);
    },
    [flash],
  );

  const loadBoard = useCallback(
    async (id: string) => {
      try {
        if (id === boardIdRef.current) {
          setBoardsOpen(false);
          return;
        }
        const epoch = boardEpoch.current;
        const { board, scene } = await api.getBoard(id);
        if (!(await flushForSwitch(epoch))) return;
        switchSession(scene.elements);
        interactedRef.current = false;
        const api_ = apiRef.current;
        if (!api_) return;
        const files = Object.values(scene.files || {});
        if (files.length) api_.addFiles(files as any);
        applyingRemoteRef.current = true;
        api_.updateScene({
          elements: scene.elements,
          appState: { ...scene.appState, theme },
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
        lastElementsRef.current = scene.elements;
        window.setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 0);
        setTitle(board.title);
        setBoardId(board.id);
        boardIdRef.current = board.id;
        savedAtRef.current = board.updated;
        setSaved("saved");
        setBoardsOpen(false);
        updateCanvasFlags(scene.elements || []);
        history.replaceState(null, "", `/?board=${board.id}`);
        window.setTimeout(() => fitCanvas(api_, false), 80);
      } catch {
        flash("could not open that board");
      }
    },
    [flash, flushForSwitch, theme, switchSession, updateCanvasFlags, fitCanvas],
  );

  if (!boot) {
    return (
      <div className="m4rk-splash">
        <img className="m4rk-splash-lockup" src="/brand-lockup.png" alt="m4rk" />
      </div>
    );
  }

  const initialData = boot.scene
    ? {
        elements: boot.scene.elements,
        appState: { ...boot.scene.appState, theme: boot.scene.appState?.theme || "dark" },
        files: boot.scene.files,
        scrollToContent: true,
      }
    : {
        appState: {
          theme: "dark",
          viewBackgroundColor: SCENE_BG,
          currentItemStrokeColor: "#1e1e1e",
        },
        scrollToContent: true,
      };

  return (
    <div className={`m4rk-shell ${dock ? "dock-open" : ""}`}>
      <header className="m4rk-bar">
        <a className="m4rk-brand" href="/" title="m4rk home">
          <img className="m4rk-bar-mark" src={workspace?.logo || "/brand-mark.png"} alt="" />
          {workspace && workspace.name !== "m4rk" ? <span className="kit-name">{workspace.name}</span> : <Wordmark />}
        </a>
        <input
          className="m4rk-title"
          value={title}
          spellCheck={false}
          onChange={(e) => {
            setTitle(e.target.value);
            interactedRef.current = true;
            scheduleSave();
          }}
          onBlur={() => {
            if (interactedRef.current) void persist();
          }}
          aria-label="board title"
        />
        <span className={`m4rk-saved is-${saved}`}>
          {saved === "saving"
            ? "saving…"
            : saved === "dirty"
              ? "unsaved"
              : saved === "error"
                ? "save failed"
                : boardId
                  ? "saved"
                  : "new board"}
        </span>
        {workspace && <button className="m4rk-btn kit-launch" onClick={() => setSetup(true)}>Workspace</button>}
        <div className="m4rk-actions">
          <button className="m4rk-btn" onClick={() => void openBoards()} title="Open a board">
            Boards
          </button>
          <button
            className="m4rk-btn"
            onClick={() => {
              void flushForSwitch(boardEpoch.current).then((ready) => {
                if (!ready) return;
                setTitle("untitled");
                setBoardId("");
                boardIdRef.current = "";
                savedAtRef.current = "";
                interactedRef.current = false;
                lastElementsRef.current = null;
                dirtyRef.current = false;
                switchSession([]);
                setSaved("new");
                setEmpty(true);
                setHasFlow(false);
                dismissWelcome();
                setDockIntent({ mode: "flow", n: Date.now() });
                apiRef.current?.updateScene({
                  elements: [],
                  appState: { viewBackgroundColor: SCENE_BG },
                  captureUpdate: CaptureUpdateAction.IMMEDIATELY,
                });
                history.replaceState(null, "", "/");
              });
            }}
            title="New board"
          >
            New
          </button>
          <button className="m4rk-btn icon" title="Open a .m4rk file" onClick={() => fileInput.current?.click()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4 19V5a2 2 0 0 1 2-2h6l6 6v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
              <path d="M12 3v6h6" />
            </svg>
          </button>
          <button className="m4rk-btn" onClick={() => void exportPNG()} title="Export PNG (also shared to the board folder)">
            PNG
          </button>
          <button className="m4rk-btn" onClick={() => void exportSVG()} title="Export SVG">
            SVG
          </button>
          <button className="m4rk-btn" title="Infrastructure symbols" onClick={() => setShowSymbols(true)}>
            Symbols
          </button>
          <button className="m4rk-btn m4rk-laser" aria-pressed={laser}
            title="Laser pointer (K) · drag to point, Esc to stop"
            onClick={() => {
              dismissWelcome();
              apiRef.current?.setActiveTool({ type: laser ? "selection" : "laser" });
            }}>Laser</button>
          <button className="m4rk-btn" onClick={() => void shareWithAgents()} title="Copy the agent-readable digest">
            Share
          </button>
          <button
            className={`m4rk-btn ${relayRoom || peers.length > 0 ? "collab-live" : ""}`}
            onClick={() => setInviteOpen(true)}
            title={
              peers.length
                ? `Live with: ${peers.map((p) => p.name).join(", ")}`
                : "Invite or join a teammate"
            }
          >
            {(relayRoom || peers.length > 0) && <span className="m4rk-live-dot" />}
            {peers.length ? `Live (${peers.length + 1})` : relayRoom ? "Room live" : "Invite"}
          </button>
          <button
            className="m4rk-btn icon"
            title="Toggle dark / paper canvas"
            onClick={() => {
              const next = theme === "dark" ? "light" : "dark";
              setTheme(next);
              apiRef.current?.updateScene({
                appState: {
                  theme: next,
                  viewBackgroundColor: "#ffffff",
                  currentItemStrokeColor: "#1e1e1e",
                } as any,
                captureUpdate: CaptureUpdateAction.NEVER,
              });
            }}
          >
            {theme === "dark" ? "◐" : "◑"}
          </button>
          <button
            className={`m4rk-btn ai ${dock ? "active" : ""}`}
            onClick={() => aiEnabled ? setDock((d) => !d) : setSettingsOpen(true)}
            title="m4rk AI"
          >
            <span className="m4rk-spark">✦</span> {aiEnabled ? "AI" : "AI settings"}
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".m4rk,.excalidraw,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFile(f);
            e.target.value = "";
          }}
        />
      </header>

      <main
        ref={canvasRef}
        className="m4rk-canvas"
        onPointerDown={() => {
          interactedRef.current = true;
          if (!welcomeDismissed) dismissWelcome();
        }}
        onKeyDown={() => {
          interactedRef.current = true;
          if (!welcomeDismissed) dismissWelcome();
        }}
      >
        <Excalidraw
          initialData={initialData as any}
          theme={theme}
          isCollaborating={peers.length > 0 || Boolean(relayRoom)}
          onPointerUpdate={(payload) => {
            collabRef.current?.sendPointer({
              pointer: payload.pointer,
              button: payload.button,
            });
          }}
          onExcalidrawAPI={(instance) => {
            if (!instance) return;
            apiRef.current = instance;
            (window as any).__m4rk = instance;
          }}
          onLibraryChange={(items) => {
            try {
              canvasRef.current?.ownerDocument.defaultView?.localStorage.setItem("m4rk:library", JSON.stringify(items));
            } catch { flash("Library available this session only. Export a copy to keep it."); }
          }}
          onInitialize={(instance) => {
            if (!instance) return;
            apiRef.current = instance;
            (window as any).__m4rk = instance;
            const els = instance.getSceneElements() || [];
            try {
              const saved = canvasRef.current?.ownerDocument.defaultView?.localStorage.getItem("m4rk:library");
              if (saved) void instance.updateLibrary({ libraryItems: JSON.parse(saved) })
                .catch(() => flash("Could not restore the local library."));
            } catch { /* Browser storage is optional. */ }
            startSession(els);
            updateCanvasFlags(els);
            if (!els.length) {
              instance.updateScene({
                appState: {
                  theme: "dark",
                  viewBackgroundColor: SCENE_BG,
                  currentItemStrokeColor: "#1e1e1e",
                } as any,
                captureUpdate: CaptureUpdateAction.NEVER,
              });
            } else {
              window.setTimeout(() => fitCanvas(instance, false), 200);
            }
          }}
          onChange={(elements, state) => {
            setLaser(state.activeTool.type === "laser");
            const selected = state.selectedElementIds;
            const count = Object.keys(selected).length;
            setSelectionCount(count > 1
              ? elements.filter(el => selected[el.id] && !isStroke(el) && !(el.type === "text" && el.containerId && selected[el.containerId])).length
              : count);
            updateCanvasFlags(elements as any[]);
            const changed = elements !== lastElementsRef.current;
            lastElementsRef.current = elements as any[];
            if (changed && !applyingRemoteRef.current) {
              collabRef.current?.notifyLocalChange();
              if (interactedRef.current) scheduleSave();
            }
          }}
          UIOptions={{
            canvasActions: {
              loadScene: false,
              saveToActiveFile: false,
              export: false,
              saveAsImage: false,
              clearCanvas: true,
              changeViewBackgroundColor: true,
              toggleTheme: false,
            },
            welcomeScreen: false,
            tools: { image: true },
          }}
        >
          <MainMenu>
            <MainMenu.DefaultItems.CommandPalette />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
            <MainMenu.Separator />
            <MainMenu.Item
              icon={<span className="m4rk-menu-icon">PNG</span>}
              onSelect={() => void exportPNG()}
            >
              Share PNG with agents
            </MainMenu.Item>
            <MainMenu.Item
              icon={<span className="m4rk-menu-icon">.m4rk</span>}
              onSelect={() => exportFile()}
            >
              Download .m4rk file
            </MainMenu.Item>
            <MainMenu.Item
              icon={<span className="m4rk-menu-icon">md</span>}
              onSelect={() => void shareWithAgents()}
            >
              Copy agent digest
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item onSelect={() => setAbout(true)}>About m4rk</MainMenu.Item>
          </MainMenu>
        </Excalidraw>

        {empty && !drawing && !welcomeDismissed && !setup && (
          <div className="m4rk-welcome">
            <div className="m4rk-welcome-inner" onPointerDown={(e) => e.stopPropagation()}>
              <button
                className="m4rk-btn ghost m4rk-welcome-close"
                onClick={() => dismissWelcome()}
                aria-label="Dismiss welcome"
                title="Dismiss"
              >
                ✕
              </button>
              <img className="m4rk-welcome-lockup" src="/brand-lockup.png" alt="m4rk — AI Collaborative Sketchboard" />
              <ul>
                <li>
                  {aiEnabled ? <><b>Sketch a flow fast</b> — ask for auth-to-product steps and see them land instantly.</>
                    : <><b>Start drawing</b> with shapes, arrows and text. AI is optional.</>}
                </li>
                <li>
                  {aiEnabled ? <><b>Revise</b> a flow in place. <code>⌘Z</code> undoes the change.</>
                    : <><b>Connect a model</b> in AI settings when you want help drawing a flow.</>}
                </li>
                <li>
                  <b>Share with agents</b> — every board writes <code>boards/&lt;id&gt;.md</code> + <code>.png</code>.
                </li>
              </ul>
              <div className="m4rk-welcome-actions">
                <button
                  className="m4rk-btn primary"
                  onClick={() => {
                    dismissWelcome();
                    if (!aiEnabled) {
                      setDock(false);
                      return;
                    }
                    setDock(true);
                    setDockIntent({ mode: "flow", n: Date.now() });
                  }}
                >
                  {aiEnabled ? (dock ? "Sketch a flow" : "Open the AI panel") : "Start drawing"}
                </button>
                <button
                  className="m4rk-btn"
                  onClick={() => {
                    dismissWelcome();
                    void openBoards();
                  }}
                >
                  Open a board
                </button>
                <button className="m4rk-btn ghost" onClick={() => {
                  dismissWelcome();
                  if (!aiEnabled) setSettingsOpen(true);
                }}>
                  {aiEnabled ? "Blank canvas" : "AI settings"}
                </button>
              </div>
            </div>
          </div>
        )}

        {drawing && <div className="m4rk-drawing">agent is drawing…</div>}
      </main>
      {about && <About onClose={() => setAbout(false)} />}

      {setup && workspace && <WorkspaceDialog initial={workspace} download={download} onClose={()=>setSetup(false)}
        save={(value,action)=>{
          setWorkspace(value);
          setSetup(false);
          dismissWelcome();
          if (action === "ai") setSettingsOpen(true);
          else if (action) void drawSpec(action, false);
        }} />}
      {settingsOpen && (
        <ProviderSettings
          key={provider?.revision}
          settings={provider}
          localPort={canvasRef.current?.ownerDocument.defaultView?.location.port || "8470"}
          onClose={() => setSettingsOpen(false)}
          onRetry={() => void refreshSettings()}
          onSave={(next) => {
            providerRequest.current++;
            setProvider(next);
            setSettingsOpen(false);
            setDock(next.provider !== "off");
            flash(next.provider === "off" ? "AI turned off" : "AI settings saved");
          }}
        />
      )}
      {showSymbols && <Symbols presets={workspace?.presets} onPlace={placeSymbol} onClose={() => setShowSymbols(false)}
        onLibrary={() => apiRef.current?.toggleSidebar({ name: "default", tab: "library", force: true })} />}
      {preview && apiRef.current && (
        <DiagramPreview preview={preview} editor={apiRef.current}
          onClose={() => setPreview(null)} onApply={applyPreview} />
      )}
      <AiDock
        key={boardEpoch.current}
        shared={Boolean(peers.length || relayRoom)}
        selected={selectionCount}
        records={records}
        onRecord={logRecord}
        onLocate={(id) => {
          const editor = apiRef.current;
          const el = editor?.getSceneElements().find(e => e.id === id);
          if (editor && el) fitCanvas(editor, true, [el]);
        }}
        onPreview={showPreview}
        onDownload={(task, text) => download(new Blob([text + "\n"], { type: "text/markdown;charset=utf-8" }),
          (titleRef.current || "m4rk") + "-" + task + ".md")}
        sessionStart={sessionStart}
        onRestart={() => {
          startSession(apiRef.current?.getSceneElements() || []);
          flash("Tracking board changes from now.");
        }}
        provider={provider}
        workspace={workspace}
        onSettings={() => setSettingsOpen(true)}
        open={dock}
        busy={busy}
        log={log}
        boardId={boardId}
        drawing={drawing}
        hasFlow={hasFlow}
        autoApply={autoApply}
        onToggleAutoApply={() => setAutoApply((v) => !v)}
        onClose={() => setDock(false)}
        onRun={runAi}
        onMarkup={runMarkup}
        onCancel={cancelAi}
        onDraw={(spec, animate) => void drawSpec(spec, animate)}
        onReplace={(spec) => replaceFlow(spec)}
        onNote={(text) => void addNote(text)}
        planSource={title + "|" + planVersion}
        onUpdatePlan={(prior, next) => setLog(previous => previous.map(item => item === prior ? next : item))}
        onPlanJson={plan => download(new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" }),
          (titleRef.current || "m4rk") + "-plan.json")}
        onClear={() => { planWatch.current = false; setLog([]); }}
        onShare={() => void shareWithAgents()}
        intent={dockIntent}
      />

      {boardsOpen && (
        <div className="m4rk-modal" onClick={() => setBoardsOpen(false)}>
          <div className="m4rk-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="m4rk-modal-head">
              <h2>boards</h2>
              <button className="m4rk-btn" onClick={() => setBoardsOpen(false)}>
                close
              </button>
            </div>
            <input
              className="m4rk-input m4rk-board-search"
              value={boardQuery}
              onChange={(e) => setBoardQuery(e.target.value)}
              placeholder="search boards"
              aria-label="search boards"
            />
            {boards.length === 0 && <p className="m4rk-muted">No boards yet.</p>}
            <ul className="m4rk-board-list">
              {boards
                .filter((b) => {
                  const q = boardQuery.trim().toLowerCase();
                  if (!q) return true;
                  return b.title.toLowerCase().includes(q) || b.id.includes(q);
                })
                .map((b) => (
                  <li key={b.id}>
                    <button onClick={() => void loadBoard(b.id)}>
                      <span className="m4rk-board-title">{b.title}</span>
                      <span className="m4rk-board-meta">
                        {b.elements} elements · {new Date(b.updated).toLocaleString()}
                        {b.png ? " · has PNG" : ""}
                      </span>
                      <code>boards/{b.id}.md</code>
                    </button>
                    <span className="m4rk-board-actions">
                      <button
                        className="m4rk-btn tiny"
                        onClick={() => void copyBoardPath(b.id)}
                        title="copy the digest path for an agent prompt"
                      >
                        path
                      </button>
                      <button
                        className="m4rk-btn tiny danger"
                        onClick={() => void deleteBoard(b.id)}
                        title="delete this board"
                      >
                        delete
                      </button>
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        </div>
      )}

      {inviteOpen && (
        <div className="m4rk-modal" onClick={() => setInviteOpen(false)}>
          <div className="m4rk-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="m4rk-modal-head">
              <h2>collaborate</h2>
              <button className="m4rk-btn" onClick={() => setInviteOpen(false)}>
                close
              </button>
            </div>

            <div className="m4rk-collab-section">
              <div className="m4rk-collab-label">Your name on cursors</div>
              <input
                className="m4rk-input"
                value={me.name || displayName}
                disabled={Boolean(me.name)}
                placeholder="Your name"
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  try {
                    localStorage.setItem("m4rk:name", e.target.value);
                  } catch {}
                }}
              />
              {me.email && <span className="m4rk-muted">signed in via Cloudflare Access ({me.email})</span>}
            </div>

            <div className="m4rk-collab-section">
              <div className="m4rk-collab-label">{workspace ? "Local board link" : "Shared host (instant — same server)"}</div>
              <p className="m4rk-muted">
                {workspace ? "This link works only on this computer." : <>Anyone with access to <code>{me.appUrl}</code> can open this board link and draw live with cursors.</>}
              </p>
              <button className="m4rk-btn" onClick={() => void copyDirectBoardLink()}>
                Copy board link
              </button>
            </div>

            {me.relayUrl ? <>
            <div className="m4rk-collab-section">
              <div className="m4rk-collab-label">
                E2EE peer invite (local-first via <code>{me.relayUrl}</code>)
              </div>
              <p className="m4rk-muted">
                Shares only this board end-to-end encrypted. Both teammates keep a local copy in{" "}
                <code>boards/</code> for their own AI agents.
              </p>
              {relayRoom ? (
                <div className="m4rk-collab-row">
                  <button
                    className="m4rk-btn primary"
                    onClick={async () => {
                      const base = (me.appUrl || location.origin).replace(/\/+$/, "");
                      const link = `${base}/join/${relayRoom.roomId}#${relayRoom.keyString}`;
                      const ok = await copyText(link);
                      flash(ok ? "E2EE invite link copied" : link);
                    }}
                  >
                    Copy E2EE link ({collabStatus})
                  </button>
                  <button
                    className="m4rk-btn danger-inline"
                    onClick={() => {
                      setRelayRoom(null);
                      if (location.pathname.startsWith("/join/")) {
                        history.replaceState(null, "", boardId ? `/?board=${boardId}` : "/");
                      }
                      flash("left E2EE room — your local copy is saved");
                    }}
                  >
                    Leave room
                  </button>
                </div>
              ) : (
                <button className="m4rk-btn primary" onClick={() => void startRelayInvite()}>
                  Start E2EE room &amp; copy link
                </button>
              )}
            </div>

            <div className="m4rk-collab-section">
              <div className="m4rk-collab-label">Join a teammate&apos;s invite link</div>
              <div className="m4rk-collab-row">
                <input
                  className="m4rk-input"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void joinRelayInvite()}
                  placeholder="http://127.0.0.1:8471/join/...#..."
                  spellCheck={false}
                />
                <button className="m4rk-btn" onClick={() => void joinRelayInvite()}>
                  Join
                </button>
              </div>
            </div>

            </> : <p className="m4rk-muted">This copy is local. To collaborate across computers, set a shared relay in custom/network.json and restart.</p>}
            {peers.length > 0 && (
              <div className="m4rk-collab-section">
                <div className="m4rk-collab-label">Connected now ({peers.length + 1})</div>
                <div className="m4rk-peer-chips">
                  <span className="m4rk-peer-chip">
                    <i style={{ background: "#2ac7b6" }} /> {activeCollabName} (you)
                  </span>
                  {peers.map((p) => (
                    <span key={p.clientId} className="m4rk-peer-chip">
                      <i style={{ background: p.color }} /> {p.name}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toast && <div className="m4rk-toast">{toast}</div>}
    </div>
  );
}
