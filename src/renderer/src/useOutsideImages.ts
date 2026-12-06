import { useEffect, useState } from "react";
import type { SessionInfo } from "../../shared/types.js";
import { timelineEnabled } from "./timeline.js";

export function useOutsideImages(session: SessionInfo | null): boolean | null {
  const id = timelineEnabled() && session?.outsideAgent && !session.outsideChat?.openInCli ? session.sessionId : null;
  const key = JSON.stringify([id, session?.outsideChat?.pick?.model, session?.outsideChat?.reportedModel]);
  const [answer, setAnswer] = useState<{ key: string; accepts: boolean } | null>(null);
  useEffect(() => {
    if (!id) return;
    let current = true;
    void window.agenc.outsideChatImages(id).catch(() => false).then(accepts => {
      if (current) setAnswer({ key, accepts });
    });
    return () => { current = false; };
  }, [id, key]);
  return answer?.key === key ? answer.accepts : null;
}
