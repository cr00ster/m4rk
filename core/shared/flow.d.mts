export type FlowTarget = { flowId?: string; ids: string[]; stamp: string };
export declare function partitionFlowElements(
  elements: readonly any[],
  selection?: string[],
  target?: FlowTarget
): FlowTarget & { flow: any[]; keep: any[]; ambiguous: boolean };
export declare function reconcileFlow(previous: any[], next: any[]): any[];
