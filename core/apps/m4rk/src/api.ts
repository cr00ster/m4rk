import type { Spec } from "../../../shared/spec";

// The entire m4rk contract with the bridge. Browser and agents use the same
// endpoints; the browser additionally keeps the editor's own scene shape.
export type BoardMeta = {
  id: string;
  title: string;
  updated: string;
  elements: number;
  md: string;
  png: string | null;
};

export type SceneFile = {
  type: string;
  version: number;
  source: string;
  elements: any[];
  appState: Record<string, any>;
  files: Record<string, any>;
};

export type { Spec, FlowNode, FlowEdge, NoteSpec } from "../../../shared/spec";

export type AiTask = "plan" | "explain" | "notes" | "flow" | "revise" | "ask"
  | "summary" | "review" | "actions" | "decisions" | "handoff" | "compare" | "selection";

export type RecordDraft = { text: string; detail: string };
export type Design = { spec: Spec; tradeoff: string };

export type IntegrationPlan = {
  title: string;
  goal: string;
  complexity: string;
  generatedAt: string;
  gaps: unknown[];
  services: unknown[];
  connections: unknown[];
  work: { id: string; task: string; roles: string[]; days: number[] | null }[];
  elapsed: number[] | null;
  labor: number[] | null;
};

export type AiResult = {
  plan?: IntegrationPlan;
  ok: boolean;
  task?: string;
  text?: string;
  summary?: string;
  spec?: Spec;
  items?: RecordDraft[];
  designs?: Design[];
  model?: string;
  error?: string;
};

const json = (r: Response) => {
  if (!r.ok) {
    return r
      .json()
      .catch(() => ({ error: `HTTP ${r.status}` }))
      .then((body) => Promise.reject(new Error(body.error || `HTTP ${r.status}`)));
  }
  return r.json();
};

export type MeInfo = {
  workspace?: boolean;
  email: string | null;
  name: string | null;
  relayUrl: string;
  appUrl: string;
};

export type Provider = "off" | "local" | "openai" | "openrouter" | "custom";
export type AiSettings = {
  provider: Provider;
  model: string;
  revision: string;
  admin: boolean;
  invalid: boolean;
  destination: string;
  endpoint?: string;
  hasKey?: boolean;
};
export type ProviderDraft = Pick<AiSettings, "provider" | "model" | "revision"> & {
  endpoint: string;
  key: string;
  keepKey: boolean;
};
export type ModelServer = { name: string; endpoint: string; models: string[] };

async function settingsRequest(action: string, draft?: ProviderDraft) {
  return json(await fetch("/api/ai/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", "x-m4rk-settings": "1" },
    body: JSON.stringify(draft || {}),
  }));
}

export const api = {
  async aiSettings(): Promise<AiSettings> {
    return json(await fetch("/api/ai/settings"));
  },
  discover(): Promise<{ servers: ModelServer[] }> {
    return settingsRequest("discover");
  },
  models(input: ProviderDraft): Promise<{ models: string[] }> {
    return settingsRequest("models", input);
  },
  testProvider(input: ProviderDraft): Promise<{ nodes: number; edges: number; ms: number }> {
    return settingsRequest("test", input);
  },
  saveProvider(input: ProviderDraft): Promise<AiSettings> {
    return settingsRequest("settings", input);
  },
  async me(): Promise<MeInfo> {
    return json(await fetch("/api/me"));
  },
  async listBoards(): Promise<{ boards: BoardMeta[] }> {
    return json(await fetch("/api/boards"));
  },
  async getBoard(id: string): Promise<{ board: BoardMeta; scene: SceneFile }> {
    return json(await fetch(`/api/boards/${encodeURIComponent(id)}`));
  },
  async createBoard(title?: string): Promise<{ board: BoardMeta }> {
    return json(
      await fetch("/api/boards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      }),
    );
  },
  async saveBoard(
    id: string,
    payload: { title?: string; scene: SceneFile },
  ): Promise<{ board: BoardMeta }> {
    return json(
      await fetch(`/api/boards/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  },
  async deleteBoard(id: string): Promise<{ ok: boolean }> {
    return json(
      await fetch(`/api/boards/${encodeURIComponent(id)}`, { method: "DELETE" }),
    );
  },
  async digest(id: string): Promise<string> {
    const r = await fetch(`/api/boards/${encodeURIComponent(id)}/digest`);
    if (!r.ok) {
      throw new Error(`HTTP ${r.status}`);
    }
    return r.text();
  },
  async uploadRender(id: string, dataURL: string): Promise<{ ok: boolean }> {
    return json(
      await fetch(`/api/boards/${encodeURIComponent(id)}/render`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataURL }),
      }),
    );
  },
  async ai(
    payload: {
      task: AiTask;
      providerRevision: string;
      prompt?: string;
      scene?: any;
      selection?: any;
      changes?: string[];
      boardId?: string;
    },
    signal?: AbortSignal,
  ): Promise<AiResult> {
    return json(
      await fetch("/api/ai", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      }),
    );
  },
  async markup(
    payload: { url: string; prompt?: string; providerRevision: string },
    signal?: AbortSignal,
  ): Promise<AiResult & { url?: string; title?: string; image?: string; pageText?: string }> {
    return json(
      await fetch("/api/markup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      }),
    );
  },
};
