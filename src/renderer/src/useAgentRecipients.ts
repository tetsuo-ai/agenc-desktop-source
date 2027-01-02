import { useRef, useState } from "react";
import { RECIPIENT_LIMIT, type ChatAgent, type ExtraRecipients } from "./components/AgentPicker.js";

interface GroupRequest {
  readonly primary: ChatAgent;
  readonly draftKey: string;
  readonly enabled: boolean;
  readonly send: (agent: ChatAgent, content: string) => Promise<string>;
  readonly opened: (ids: string[]) => void;
  readonly error: (message: string) => void;
}

/** Recipients belong to this draft. After sending, follow-ups belong to the focused conversation again. */
export function useAgentRecipients({ primary, draftKey, enabled, send, opened, error }: GroupRequest) {
  const [selection, setSelection] = useState<{ key: string; ids: ChatAgent[] } | null>(null);
  const starting = useRef(false);
  const selected = enabled && selection?.key === draftKey ? selection.ids : [primary];
  const addressed = selected.length !== 1 || selected[0] !== primary;
  const recipients: ExtraRecipients | undefined = enabled ? {
    agents: selected,
    toggle: (id: ChatAgent) => {
      setSelection(current => {
        const ids = current?.key === draftKey ? current.ids : [primary];
        if (ids.includes(id)) return { key: draftKey, ids: ids.length === 1 ? [primary] : ids.filter(agent => agent !== id) };
        return { key: draftKey, ids: ids.length < RECIPIENT_LIMIT ? [...ids, id] : ids };
      });
    },
  } : undefined;

  function sendGroup(content: string, images: readonly string[] = []): boolean {
    if (!addressed || starting.current) return false;
    if (images.length) { error("Text only"); return false; }
    starting.current = true;
    setSelection(null);
    void Promise.allSettled(selected.map(agent => send(agent, content))).then(results => {
      const ids = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
      if (ids.length) opened(ids);
      const errors = results.flatMap(result => result.status === "rejected"
        ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []);
      if (errors.length) error(errors.join(" · "));
    }).finally(() => { starting.current = false; });
    return true;
  }
  return { recipients, selected, addressed, sendGroup };
}
