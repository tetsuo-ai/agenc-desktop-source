/** Read-only composer discovery. Paths are names only, never file contents. */
export interface ComposerProject {
  readonly cwd: string;
  readonly sessionId?: string;
}
export interface ComposerFileResults {
  readonly paths: readonly string[];
  readonly limited: boolean;
}
export interface ComposerSkill {
  /** Older Core inventories omit origin. */
  readonly origin?: string;
  readonly name: string;
  readonly description: string;
}
