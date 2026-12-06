/**
 * On the welcome screen (git panel, AGENC_DESKTOP_TIMELINE=1): run the next
 * chat in a new worktree on a new branch, named from its first message.
 * Shown only when the chosen folder is a git project with a commit.
 */
import { useEffect, useState, type ReactNode } from "react";
import { BranchIcon } from "./ActionIcons.js";

export function WorktreeStartToggle({ cwd, on, onChange }: {
  readonly cwd: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}): ReactNode {
  const [branch, setBranch] = useState<string | null>(null);
  const [usable, setUsable] = useState(false);
  useEffect(() => {
    let live = true;
    setUsable(false);
    if (!cwd) return;
    void window.agenc.gitPanelStatus(cwd).then((status) => {
      if (!live) return;
      setUsable(status.head !== null);
      setBranch(status.branch);
    }).catch(() => { if (live) setUsable(false); });
    return () => { live = false; };
  }, [cwd]);
  useEffect(() => { if (!usable && on) onChange(false); }, [usable, on, onChange]);
  if (!usable) return null;
  return (
    <div className="worktree-start">
      <button
        type="button"
        className={`worktree-start-btn${on ? " on" : ""}`}
        aria-pressed={on}
        title={on ? "The next chat gets its own folder and branch" : "Run the next chat in its own worktree"}
        onClick={() => onChange(!on)}
      >
        <BranchIcon />
        <span>new worktree</span>
      </button>
      {on && (
        <span className="worktree-start-note">
          {branch ?? "current commit"}
        </span>
      )}
    </div>
  );
}
