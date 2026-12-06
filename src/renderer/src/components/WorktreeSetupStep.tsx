import { useEffect, useState } from "react";
import type { GitSetupRun } from "../../../shared/gitPanel.js";

export function WorktreeSetupStep({ cwd }: { cwd: string }) {
  const [run, setRun] = useState<GitSetupRun | null>(null);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function read() {
      const next = await window.agenc.gitPanelSetupRun?.(cwd).catch(() => null);
      if (!live) return;
      setRun(next ?? null);
      if (next?.state === "running") timer = window.setTimeout(read, 1500);
    }
    void read();
    return () => { live = false; window.clearTimeout(timer); };
  }, [cwd]);
  if (!run) return null;
  return <details className="worktree-setup-step">
    <summary>Worktree setup <span>{run.state}</span></summary>
    <pre>{run.tail || (run.state === "running" ? "Running…" : "No output.")}</pre>
  </details>;
}
