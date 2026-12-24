import { useEffect, useState } from "react";
import type { GitSetupRun } from "../../../shared/gitPanel.js";

interface SetupRunSnapshot {
  readonly cwd: string;
  readonly run: GitSetupRun | null;
}

export function WorktreeSetupStep({ cwd }: { cwd: string }) {
  const [snapshot, setSnapshot] = useState<SetupRunSnapshot | null>(null);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    setSnapshot(null);
    async function read() {
      const next = await window.agenc.gitPanelSetupRun?.(cwd).catch(() => null);
      if (!live) return;
      setSnapshot({ cwd, run: next ?? null });
      if (next?.state === "running") timer = window.setTimeout(read, 1500);
    }
    void read();
    return () => {
      live = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [cwd]);
  const run = snapshot?.cwd === cwd ? snapshot.run : null;
  if (!run) return null;
  return <details className="worktree-setup-step">
    <summary>Worktree setup <span>{run.state}{run.holds === true && ", your message waits for it"}</span></summary>
    <pre>{run.tail || (run.state === "running" ? "Running…" : "No output.")}</pre>
  </details>;
}
