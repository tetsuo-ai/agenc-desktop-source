import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatTurn } from "../../turnModel.js";
import type { TranscriptItem } from "../../sessionProjection.js";
import { cleanTurnError } from "../../sessionNotice.js";

type Assistant = Extract<TranscriptItem, { kind: "assistant" }>;
type Reading = { key: string; spoken: string; errors: Set<string> };

/** Read through a sentence or paragraph break. Long unpunctuated prose can pause at a word. */
function readyLength(text: string): number {
  let end = 0;
  for (const match of text.matchAll(/[.!?…](?=\s|$)|\n\s*\n/g)) end = match.index + match[0].length;
  if (!end && text.length >= 240) end = Math.max(0, text.lastIndexOf(" "));
  return end;
}

/** Stable live regions alongside the transcript. History remains available to the reading cursor. */
export function TurnAnnouncements({ turn, activity, opening, sent, markdown, announcedError }: {
  turn: ChatTurn | undefined;
  activity: string;
  opening: boolean;
  sent: number | undefined;
  markdown: (item: Assistant) => string;
  announcedError: string | undefined;
}) {
  const latest = useRef({ turn, markdown, announcedError });
  useLayoutEffect(() => { latest.current = { turn, markdown, announcedError }; }, [turn, markdown, announcedError]);
  const reading = useRef<Reading | null>(null);
  const previousSend = useRef(sent);
  const sentBeforeAdmission = useRef(false);
  const [status, setStatus] = useState("");
  const [answer, setAnswer] = useState({ sequence: 0, text: "" });
  const [error, setError] = useState({ sequence: 0, text: "" });
  const key = turn?.user?.clientMessageId ?? turn?.user?.id ?? turn?.id;
  const previousKey = useRef(key);
  const running = turn?.running === true;
  const end = turn?.end?.state;

  useEffect(() => {
    if (!activity || opening) { setStatus(""); return; }
    // A tool that starts and finishes immediately need not interrupt the answer.
    const timer = window.setTimeout(() => setStatus(activity), 450);
    return () => window.clearTimeout(timer);
  }, [activity, opening]);

  useEffect(() => {
    if (previousSend.current !== sent) sentBeforeAdmission.current = true;
    const newTurn = key !== previousKey.current;
    previousKey.current = key;
    previousSend.current = sent;
    if (opening || !key) { reading.current = null; return; }
    if (reading.current?.key !== key) {
      if (!running && !(newTurn && sentBeforeAdmission.current)) return;
      sentBeforeAdmission.current = false;
      setAnswer(last => last.text ? { ...last, text: "" } : last);
      setError(last => last.text ? { ...last, text: "" } : last);
      reading.current = { key, spoken: "", errors: new Set() };
    }
    const cursor = reading.current;
    function publish() {
      const { turn: current, markdown: textOf, announcedError: notice } = latest.current;
      if (!current) return;
      const message = current.span.filter((item): item is Assistant => item.kind === "assistant").map(textOf).filter(Boolean).join("\n\n");
      // The committed message can acquire a different item id from its streaming overlay.
      const from = message.startsWith(cursor.spoken) ? cursor.spoken.length : 0;
      const pending = message.slice(from);
      const length = current.running ? readyLength(pending) : pending.length;
      const text = pending.slice(0, length).trim();
      if (text) {
        cursor.spoken = message.slice(0, from + length);
        setAnswer(last => ({ sequence: last.sequence + 1, text }));
      }
      const failures = current.span.flatMap(item => item.kind === "error" ? [item.text] : []);
      if (current.end?.state === "failed") failures.push(current.end.message);
      if (current.end?.state === "interrupted" && !failures.length) failures.push("Turn interrupted.");
      const fresh: string[] = [];
      for (const failure of failures) {
        if (!failure || cursor.errors.has(failure)) continue;
        cursor.errors.add(failure);
        if (failure !== notice && cleanTurnError(failure) !== notice) fresh.push(failure);
      }
      if (fresh.length) setError(last => ({ sequence: last.sequence + 1, text: fresh.join(" ") }));
    }
    if (!running) { publish(); return; }
    // Sampling bounds speech even when Core sends one delta per character. On completion flush the tail.
    const timer = window.setInterval(publish, 1800);
    return () => window.clearInterval(timer);
  }, [key, running, end, opening, sent]);

  return <div className="visually-hidden">
    <div role="status" aria-label="Turn activity" aria-live="polite" aria-atomic="true">{status}</div>
    <div role="status" aria-label="Answer" aria-live="polite" aria-atomic="true"><span key={answer.sequence}>{answer.text}</span></div>
    <div role="alert" aria-label="Turn error" aria-atomic="true"><span key={error.sequence}>{error.text}</span></div>
  </div>;
}
