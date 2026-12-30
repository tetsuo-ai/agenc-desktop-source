import { useLayoutEffect, useRef, useState } from "react";
import { useFocusBack } from "./marketFocus.js";

/** A file this screen read in parts and checked. */
export interface ReadFile { readonly name: string; readonly bytes: Uint8Array }

/** Saves a checked file through the app, which asks where and marks it the way the system marks a download. */
export function SaveReadFile({ file }: { readonly file: ReadFile }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const keep = useFocusBack(saving);
  // A verified read supplies a new byte array. HeldResult can wrap that same array in a new object.
  const pending = useRef<object | null>(null);
  useLayoutEffect(() => {
    setSaved(null);
    setSaving(false);
    return () => { pending.current = null; };
  }, [file.name, file.bytes]);
  const save = async () => {
    if (pending.current) return;
    const operation = {};
    pending.current = operation;
    setSaving(true);
    try {
      const result = await window.agenc.marketSaveReadFile(file.name, file.bytes);
      if (pending.current !== operation) return;
      if (result.ok) setSaved(`Saved to ${result.path}`);
      else if (!result.cancelled) setSaved(result.message);
    } catch {
      if (pending.current === operation) setSaved("The file could not be saved there.");
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setSaving(false);
      }
    }
  };
  return <span>
    <button type="button" className="market-link" disabled={saving} onClick={event => { keep(event); void save(); }}>Save verified {file.name}</button>
    <small className={saved ? "market-muted" : "market-sr"} role="status">{saved && " " + saved}</small>
  </span>;
}
