export type NodeStyle = { bg: string; stroke: string };
export declare const NODE_STYLE: Record<string, NodeStyle>;
export declare const NOTE_STYLE: Record<string, NodeStyle>;
export declare function layoutNodes(
  nodes: Array<{ id?: string; label?: string; kind?: string; w?: number; h?: number }>,
  edges: Array<{ from?: string; to?: string }>
): Map<string, { x: number; y: number; w: number; h: number }>;
export declare function edgePoints(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): { from: { x: number; y: number }; to: { x: number; y: number } };
export type FlowNode = {
  id: string;
  label: string;
  subtitle?: string;
  lane?: string;
  symbol?: keyof typeof import("./symbols.mjs").symbols;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  kind?: "step" | "decision" | "note" | "system" | "person";
};
export type FlowEdge = {
  from: string;
  to: string;
  label?: string;
  style?: "sync" | "async" | "error";
};
export type NoteSpec = {
  text: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: "amber" | "green" | "red" | "ink";
};
export type Spec = {
  title?: string;
  layout?: "auto" | "LR" | "TB";
  lanes?: Array<{ id: string; label: string; subtitle?: string }>;
  nodes?: FlowNode[];
  edges?: FlowEdge[];
  notes?: NoteSpec[];
};
export type LayoutOptions = {
  flowId?: string;
  width?: number;
  height?: number;
  previous?: Map<string, { x: number; y: number; lane?: string }>;
};
export declare function specToSkeleton(spec: Spec, options?: LayoutOptions): any[];
export declare function convertFlow(
  spec: Spec,
  convert: (skeleton: any[], options: { regenerateIds: boolean }) => any[],
  options?: LayoutOptions
): any[];
