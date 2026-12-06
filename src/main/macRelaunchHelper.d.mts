export function alive(pid: number): boolean;
export function lockOwner(profile: string): number;
export function bundleProcesses(inspector: string, paths: readonly string[], pid?: number): number[];
export function retireBackups(root: string, inspector: string): Promise<boolean>;
