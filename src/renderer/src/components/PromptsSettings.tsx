/**
 * Settings > Prompts: the saved prompts, edited in place. One row per
 * prompt with move, edit and delete; the editor is a name and a text.
 * A draft handed in from a sent message opens unsaved, so nothing is
 * kept until the person saves it.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  addSavedPrompt,
  deleteSavedPrompt,
  moveSavedPrompt,
  promptNameFromText,
  updateSavedPrompt,
  useSavedPrompts,
} from "../savedPrompts.js";
import { SETTING_NOTE, settingAttrs, settingRows } from "../settingsSearch.js";
import "./prompts-settings.css";

export const PROMPT_ROWS = settingRows("prompts", {
  savedPrompts: {
    name: "Saved prompts",
    desc: "Text you send often, kept on this computer. Pick one in the message box to put it at the cursor.",
    also: ["templates", "snippets", "reuse", "checklist"],
  },
});

/** A new prompt handed in from elsewhere, not yet saved. `seq` tells drafts apart. */
export interface PromptDraft {
  readonly text: string;
  readonly seq: number;
}

interface Editing {
  /** Null for a prompt that does not exist yet. */
  readonly id: string | null;
  readonly name: string;
  readonly text: string;
}

export function PromptsSettings({ initialDraft = null }: {
  readonly initialDraft?: PromptDraft | null;
}): ReactNode {
  const prompts = useSavedPrompts();
  const [editing, setEditing] = useState<Editing | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);

  // A draft from a sent message opens the editor on it, once per draft.
  const draftSeq = initialDraft?.seq;
  useEffect(() => {
    if (initialDraft === null) return;
    setEditing({ id: null, name: promptNameFromText(initialDraft.text), text: initialDraft.text });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftSeq]);

  useEffect(() => {
    if (editing !== null) nameRef.current?.focus();
  }, [editing?.id, draftSeq]);

  const save = (): void => {
    if (editing === null || editing.text.trim().length === 0) return;
    if (editing.id === null) addSavedPrompt(editing.name, editing.text);
    else updateSavedPrompt(editing.id, editing.name, editing.text);
    setEditing(null);
  };

  return (
    <>
      <h1 className="settings-heading">Prompts</h1>
      <div className="settings-group-label">Saved prompts</div>
      <div className="settings-group prompts-group" {...settingAttrs(PROMPT_ROWS.savedPrompts)}>
        <p className="prompts-intro" {...SETTING_NOTE}>
          Text you send often, kept on this computer. In the message box,
          the Prompts button (or Ctrl/Cmd+P) puts one at the cursor.
        </p>
        {prompts.length === 0 && editing === null && (
          <p className="prompts-empty" {...SETTING_NOTE}>
            No saved prompts yet. Add one here, or use “Save as prompt”
            under a message you sent.
          </p>
        )}
        {prompts.map((prompt, index) => (
          <div className="prompt-row" key={prompt.id} {...SETTING_NOTE}>
            <div className="prompt-row-text">
              <div className="prompt-row-name">{prompt.name}</div>
              <div className="prompt-row-preview">
                {prompt.text.split("\n").find((line) => line.trim().length > 0) ?? ""}
              </div>
            </div>
            <div className="prompt-row-actions">
              <button
                type="button"
                className="ghost-btn"
                aria-label={`Move ${prompt.name} up`}
                disabled={index === 0}
                onClick={() => moveSavedPrompt(prompt.id, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="ghost-btn"
                aria-label={`Move ${prompt.name} down`}
                disabled={index === prompts.length - 1}
                onClick={() => moveSavedPrompt(prompt.id, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditing({ id: prompt.id, name: prompt.name, text: prompt.text })}
              >
                Edit
              </button>
              <button
                type="button"
                className="btn-danger"
                aria-label={`Delete ${prompt.name}`}
                onClick={() => {
                  if (editing?.id === prompt.id) setEditing(null);
                  deleteSavedPrompt(prompt.id);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        ))}
        {editing !== null ? (
          <div className="prompt-editor" {...SETTING_NOTE}>
            <label className="prompt-field">
              <span>Name</span>
              <input
                ref={nameRef}
                type="text"
                value={editing.name}
                placeholder="What this prompt is for"
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
              />
            </label>
            <label className="prompt-field">
              <span>Text</span>
              <textarea
                value={editing.text}
                rows={6}
                placeholder="The text to put in the message box"
                onChange={(event) => setEditing({ ...editing, text: event.target.value })}
              />
            </label>
            <div className="prompt-editor-actions">
              <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={editing.text.trim().length === 0}
                onClick={save}
              >
                {editing.id === null ? "Add prompt" : "Save prompt"}
              </button>
            </div>
          </div>
        ) : (
          <div className="prompts-add" {...SETTING_NOTE}>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setEditing({ id: null, name: "", text: "" })}
            >
              Add prompt
            </button>
          </div>
        )}
      </div>
    </>
  );
}
