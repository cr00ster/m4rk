export declare function mergeElements<T extends { id: string; version?: number; versionNonce?: number; isDeleted?: boolean }>(
  local: readonly T[],
  remote: readonly T[],
): T[];
export declare function mergeFiles(
  localFiles: Record<string, any> | undefined,
  remoteFiles: Record<string, any> | undefined,
): Record<string, any>;
export declare function diffElements<T extends { id: string; version?: number; versionNonce?: number; isDeleted?: boolean }>(
  elements: readonly T[],
  sentMap: Map<string, string>,
): T[];
