/**
 * Rich transcript presentation: Markdown, TeX, charts and diagrams. Every
 * surface is built from React nodes, never executable model-supplied markup.
 */

import { MessageErrorBoundary } from "./MessageErrorBoundary.js";
import { ownValue } from "../../../shared/ownValue.js";

import { type MouseEvent as ReactMouseEvent, type ReactNode, createContext, useContext, memo, useLayoutEffect, useMemo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { common, createLowlight } from "lowlight";
import type { ElementContent } from "hast";
import { InlineScan, inlineCodeAt, inlineMathAt, isEscaped, markdownLinkAt, safeMarkdownHref, splitRichTextBlocks, type RichTextBlock } from "../richText.js";
import { isTableAt, markdownLine } from "../markdownBlocks.js";
export { isTableAt } from "../markdownBlocks.js";
import { parseMarkdownStream, type MarkdownStream } from "../streamMarkdown.js";
import { motionEnabled, reducedMotion, useWordReveal } from "../motion.js";
import { fading, nextBursts, renderedLength, wrapFresh, type FreshBlock } from "../streamMotion.js";
import { MathEquation } from "./MathEquation.js";
import { fileUrlPath, filePathAt, looksLikeFilePath, type ResolvedMessagePath } from "../filePathLinks.js";
import { isWebPage, openWebPageInDesktop } from "../chatLinks.js";
import { RichChart } from "./RichChart.js";
import { FinancialChart } from "./FinancialChart.js";
import { RichDiagram } from "./RichDiagram.js";
import { CopyIcon } from "./ActionIcons.js";
import { displayTableCsv, type DisplayTable } from "../displaySpec.js";
import { useBrowserSuspension } from "../useBrowserSuspension.js";
import { compactRunOutput, runOutputLabel, runOutputText, runWaitingForInput, unsafeRunText } from "../../../shared/runCommand.js";

const lowlight = createLowlight(common);
// registered() delegates to highlight.js getLanguage(). Only pass enumerated
// language names to the highlighter, never arbitrary fence tags as lookup keys.
const HIGHLIGHT_LANGUAGES = new Set(lowlight.listLanguages());

const AUTO_SUBSET = [
  "javascript",
  "typescript",
  "python",
  "java",
  "bash",
  "json",
  "rust",
  "go",
  "cpp",
  "css",
  "xml",
];

/**
 * highlight.js grammars can be superlinear on degenerate input (a long run
 * of one letter, or an alternating two-letter run): scoring that against
 * every language in AUTO_SUBSET measured ~200ms at this length and grows
 * worse than quadratically past it (435ms at 8,000 chars, 647ms at 10,000,
 * 2.6s at 20,000). Ordinary code, even a few hundred repetitive lines,
 * stays under 30ms at this length regardless of shape, so only degenerate
 * unlabeled fences lose highlighting.
 */
const AUTO_HIGHLIGHT_MAX_LENGTH = 5_000;

/**
 * A single named grammar is usually far cheaper than scoring the whole
 * subset, but a few (ini, typescript, java...) share the same kind of
 * blowup on repeated-token input: the worst measured (ini, an alternating
 * two-letter run) took ~206ms at this length. Ordinary source in any
 * language, even a large file, highlights in milliseconds regardless of
 * length, so this only gives up highlighting on adversarial content.
 */
const LABELED_HIGHLIGHT_MAX_LENGTH = 7_000;

const EXT_LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "csharp",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  md: "markdown",
  html: "xml",
  xml: "xml",
  svg: "xml",
  css: "css",
  scss: "scss",
  less: "less",
  sql: "sql",
  php: "php",
  swift: "swift",
  lua: "lua",
};

const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  py: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  "c++": "cpp",
  golang: "go",
};

/**
 * Fence info strings arrive as plain languages ("ts") but also as file
 * references ("74:106:GameOfLife.java", "src/app.py"): show a clean
 * label and derive the highlight language from the extension.
 */
function codeMeta(lang: string | undefined): {
  readonly language: string | null;
  readonly label: string | null;
} {
  if (lang === undefined || lang.trim().length === 0) {
    return { language: null, label: null };
  }
  const tail = lang.split(":").filter((part) => part.length > 0).pop() ?? lang;
  const file = tail.split("/").pop() ?? tail;
  const dot = file.lastIndexOf(".");
  if (dot > 0) {
    const ext = file.slice(dot + 1).toLowerCase();
    return { language: ownValue(EXT_LANGUAGES, ext) ?? null, label: file };
  }
  const normalized = ownValue(LANG_ALIASES, file.toLowerCase()) ?? file.toLowerCase();
  return {
    language: HIGHLIGHT_LANGUAGES.has(normalized) ? normalized : null,
    label: file,
  };
}

interface TokenRun {
  readonly className: string;
  readonly text: string;
}

/** Flatten a highlight tree into class-tagged text runs. */
function flattenTokens(
  nodes: readonly ElementContent[],
  inherited: string,
  out: TokenRun[],
): void {
  for (const node of nodes) {
    if (node.type === "text") {
      out.push({ className: inherited, text: node.value });
    } else if (node.type === "element") {
      const own = Array.isArray(node.properties?.className)
        ? node.properties.className.join(" ")
        : "";
      flattenTokens(
        node.children as ElementContent[],
        `${inherited} ${own}`.trim(),
        out,
      );
    }
  }
}

/** Highlighted lines: token runs split at newlines, grouped per line. */
function highlightLines(code: string, language: string | null, plain: boolean): TokenRun[][] {
  let runs: TokenRun[] = [];
  const maxLength = language !== null ? LABELED_HIGHLIGHT_MAX_LENGTH : AUTO_HIGHLIGHT_MAX_LENGTH;
  if (!plain && code.length <= maxLength) {
    try {
      const tree =
        language !== null
          ? lowlight.highlight(language, code)
          : lowlight.highlightAuto(code, { subset: AUTO_SUBSET });
      flattenTokens(tree.children as ElementContent[], "", runs);
    } catch {
      runs = [];
    }
  }
  // highlightAuto returns an empty tree when no language in the subset
  // scores above zero (plain text, logs, an untagged "RETRY_ME"). Any tree
  // that does not reproduce the source verbatim, including a block skipped
  // above for being past the highlight bound, falls back to plain text so
  // the block never renders empty.
  if (runs.map((run) => run.text).join("") !== code) {
    runs = [{ className: "", text: code }];
  }
  const lines: TokenRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part.length > 0) {
        lines[lines.length - 1]?.push({ className: run.className, text: part });
      }
    });
  }
  return lines;
}

/**
 * Past this many lines a block renders as one text node. A span per line
 * (it carries the optional line numbers) turned a 130,000-line table
 * fallback into 130,000 elements, rebuilt on every streaming update. Such
 * a block loses its line numbers and highlighting but keeps every character.
 */
const CODE_LINE_ELEMENTS_MAX = 5_000;

function hasMoreLinesThan(code: string, max: number): boolean {
  let lines = 1;
  for (let index = code.indexOf("\n"); index !== -1; index = code.indexOf("\n", index + 1)) {
    lines += 1;
    if (lines > max) return true;
  }
  return false;
}

/** `plain` shows the text as is: no language detection, no highlighting. */
interface BlockRun {
  readonly terminalId?: string;
  readonly operationId?: string;
  readonly text: string;
  readonly running: boolean;
  readonly exitCode?: number;
  readonly error?: string;
  readonly startedAt: number;
}

export function RunOutputPanel({ run, runSessionId }: { run: BlockRun; runSessionId?: string }): ReactNode {
  const waitingForInput = runWaitingForInput(run.text, run.running, run.startedAt, Date.now());
  return <div className="code-run-output" role="status">
    <div className="code-run-output-bar">
      <span>{runOutputLabel(run.running, run.exitCode)}</span>
      {run.terminalId && <button className={waitingForInput ? "code-run-show-terminal waiting" : "code-run-show-terminal"} onClick={() => { if (runSessionId) void window.agenc.terminalShow(runSessionId, run.terminalId!); }}>Show terminal</button>}
    </div>
    {waitingForInput && <div className="code-run-waiting">Waiting for input. Type in the terminal.</div>}
    <pre>{runOutputText(run.text, run.running, run.error)}</pre>
  </div>;
}
const blockRuns = new Map<string, BlockRun>();
const blockRunListeners = new Map<string, Set<() => void>>();
function setBlockRun(key: string, run: BlockRun | null): void {
  if (run) blockRuns.set(key, run);
  else blockRuns.delete(key);
  for (const listener of blockRunListeners.get(key) ?? []) listener();
}
function subscribeBlockRun(key: string, listener: () => void): () => void {
  const listeners = blockRunListeners.get(key) ?? new Set<() => void>();
  listeners.add(listener);
  blockRunListeners.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) blockRunListeners.delete(key);
  };
}
export function clearBlockRunsForSession(sessionId: string): void {
  for (const key of blockRuns.keys()) if (key.startsWith(`${sessionId}:`)) setBlockRun(key, null);
}

/** The open line stays plain. Complete short lines use only the named grammar. */
const StreamingCodeLine = memo(function StreamingCodeLine({ text, language }: { text: string; language: string | null }) {
  const runs = language && text.length <= 512 ? highlightLines(text, language, false)[0] : undefined;
  return <span className="code-line">{runs ? runs.map((run, i) =>
    run.className ? <span key={i} className={run.className}>{run.text}</span> : run.text) : text}{"\n"}</span>;
});

export const TimelineAnswerContext = createContext(false);

/**
 * The chat's look (src/renderer/src/look/prose.css): a timeline answer with the
 * switch on. motionEnabled() is timelineEnabled() without importing the
 * timeline, and it is what puts `tl-look` on the root, so markup and styles
 * change together. Everything else renders exactly as before.
 */
function useProseLook(): boolean {
  return useContext(TimelineAnswerContext) && motionEnabled();
}

/** A page with a folded corner, drawn for the file links in an answer (and a local page's or file's card). */
export function FileLinkIcon(): ReactNode {
  return (
    <svg className="md-file-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M4.75 1.75h4.5l3 3v8.5a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z M9.25 1.75V4a.75.75 0 0 0 .75.75h2.25"
        fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The copy button's mark for a moment after it copied. */
function CopiedIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="copied" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CodeBlock({ code, lang, plain = false, streamingCode = false, runSessionId, runKey, runPlatform, terminalAvailable, runShells, allowRun = true }: {
  code: string; lang?: string; plain?: boolean; streamingCode?: boolean; runSessionId?: string; runKey?: string;
  runPlatform?: string; terminalAvailable?: boolean; runShells?: Record<string, { available: boolean; reason?: string }>; allowRun?: boolean;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const run = useSyncExternalStore(
    (listener) => runKey ? subscribeBlockRun(runKey, listener) : () => {},
    () => runKey ? blockRuns.get(runKey) ?? null : null,
    () => null,
  );
  const updateRun = (next: BlockRun): void => {
    if (runKey) setBlockRun(runKey, next);
  };
  const shellTags = runPlatform === "win32" ? ["powershell", "pwsh", "ps1", "cmd", "bat"] : ["bash", "sh", "zsh", "shell", "console"];
  const runnable = allowRun && !plain && !!runSessionId && !!runKey && terminalAvailable === true && shellTags.includes(lang?.trim().toLowerCase() ?? "");
  const header = useContext(TimelineAnswerContext) || runnable;
  const look = useProseLook();
  const copyLabel = copied ? "Copied" : "Copy";
  const unsafe = unsafeRunText(code);
  // Unknown availability (not reported yet, or an older bridge) leaves Run
  // enabled: the main process still refuses a missing shell with a clear error.
  const shell = ownValue(runShells, lang?.trim().toLowerCase() ?? "");
  const runDisabled = unsafe || shell?.available === false || run?.running === true;
  const runTitle = unsafe ? "Command contains hidden characters"
    : shell?.available === false ? shell.reason ?? "This shell is not available"
      : run?.running ? "Command is running" : "Run in terminal";
  useEffect(() => {
    if (!run?.operationId || !run.terminalId || !runSessionId || !run.running) return;
    let closed = false;
    const read = (): void => {
      void window.agenc.terminalReadBlock(runSessionId, run.terminalId!, run.operationId!).then(result => {
        if (closed) return;
        const next: BlockRun = { terminalId: run.terminalId, operationId: run.operationId,
          text: compactRunOutput(result.text), running: result.error === undefined && result.commandExitCode === undefined && result.state !== "exited",
          startedAt: run.startedAt,
          ...(result.error === undefined ? {} : { error: result.error }),
          ...(result.commandExitCode === undefined ? {} : { exitCode: result.commandExitCode }) };
        updateRun(next);
      }).catch((error: unknown) => {
        if (!closed) updateRun({ ...run, running: false, error: String(error) });
      });
    };
    read();
    const timer = window.setInterval(read, 250);
    return () => { closed = true; window.clearInterval(timer); };
  }, [run?.terminalId, run?.operationId, run?.running, runSessionId]);
  const { language, label } = codeMeta(lang);
  const lines = useMemo(() => streamingCode || hasMoreLinesThan(code, CODE_LINE_ELEMENTS_MAX)
    ? null : highlightLines(code, language, plain), [code, language, plain, streamingCode]);
  const preview = streamingCode && code.length <= LABELED_HIGHLIGHT_MAX_LENGTH && !hasMoreLinesThan(code, 128) ? code.split("\n") : null;
  return (
    <div className={`code-block${runnable ? " has-run" : header ? " has-header" : ""}`}>
      {header && <div className="code-header">
        <span className="code-header-language">{label || lang || "text"}</span>
        <div className="code-actions">
          {runnable && <span title={runDisabled ? runTitle : undefined}><button className="code-run" disabled={runDisabled} title={runTitle}
            onClick={(event) => {
              if (!runSessionId || !runKey || !event.currentTarget.isConnected || blockRuns.get(runKey)?.running) return;
              const startedAt = Date.now();
              updateRun({ text: "", running: true, startedAt });
              void window.agenc.terminalRunBlock(runSessionId, code, lang ?? "").then(result => {
                updateRun({ ...result, text: "", running: true, startedAt });
              }).catch((error: unknown) => updateRun({ text: "", running: false, error: String(error), startedAt }));
            }}>Run</button></span>}
          <button className="code-copy" {...(look ? { "aria-label": copyLabel, title: copyLabel } : {})} onClick={() => {
            void navigator.clipboard.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}>{look ? copied ? <CopiedIcon /> : <CopyIcon /> : copied ? "copied" : "copy"}</button>
        </div>
      </div>}
      <pre>
        {preview ? preview.map((line, i) => <StreamingCodeLine key={i} text={line} language={i + 1 < preview.length ? language : null} />) : lines === null ? `${code}\n` : lines.map((runs, index) => (
          <span className="code-line" key={index}>
            {runs.map((run, runIndex) =>
              run.className.length > 0 ? (
                <span key={runIndex} className={run.className}>
                  {run.text}
                </span>
              ) : (
                run.text
              ),
            )}
            {"\n"}
          </span>
        ))}
      </pre>
      {!header && <div className="code-actions"><button
        className="code-copy"
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? "copied" : "copy"}
      </button>
      </div>}
      {run && <RunOutputPanel run={run} runSessionId={runSessionId} />}
    </div>
  );
}

/**
 * How links and math render. An approval preview shows links as inert text
 * and math as its literal source, so nothing it approves is out of sight.
 */
interface InlineOptions {
  readonly taskLists?: boolean;
  readonly inertLinks: boolean;
  readonly literalMath: boolean;
  readonly insideLink?: boolean;
  readonly filePaths?: Readonly<Record<string, ResolvedMessagePath>>;
  readonly onFileClick?: (path: ResolvedMessagePath) => void;
  /** The chat's look (useProseLook): file icons, nested lists, number columns, table scroller, copy and open. */
  readonly look?: boolean;
}

const LIVE_LINKS: InlineOptions = { inertLinks: false, literalMath: false };

/** The chat's look: a click on an https link opens it in Desktop's own browser pane, never the system's browser. */
function openInDesktop(event: ReactMouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  openWebPageInDesktop(event.currentTarget.getAttribute("href") ?? "");
}

/** A link to a file the main process found in the chat's folder, named by its last part. */
function fileLink(file: ResolvedMessagePath, key: string, options: InlineOptions): ReactNode {
  const name = file.path.split(/[\\/]/).pop();
  return <button key={key} className="message-file-link" title={file.path} onClick={() => options.onFileClick?.(file)}>
    {options.look ? <><FileLinkIcon />{name}</> : name}</button>;
}

export function bareUrlAt(text: string, index: number): string | null {
  const match = /^https?:\/\/\S+/i.exec(text.slice(index));
  if (!match) return null;
  const url = match[0];
  let endIndex = url.length;
  const counts: Record<string, number> = { "(": 0, ")": 0, "[": 0, "]": 0, "{": 0, "}": 0 };
  const opening: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  for (const char of url) if (char in counts) counts[char]++;
  while (endIndex > 0) {
    const end = url[endIndex - 1];
    const open = opening[end];
    if (/[.,;:!?"'“”‘’]/u.test(end) || open && counts[end] > counts[open]) {
      if (end in counts) counts[end]--;
      endIndex--;
      continue;
    }
    break;
  }
  return endIndex ? url.slice(0, endIndex) : null;
}

/** Font-independent bars; the source stays selectable and readable by assistive technology. */
function InlineSparkline({ text }: { readonly text: string }): ReactNode {
  const width = text.length * 5 - 2;
  return (
    <span className="md-sparkline" style={{ width }}>
      <span className="visually-hidden">{text}</span>
      <svg viewBox={`0 0 ${width} 28`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <line className="md-sparkline-baseline" x1={0} y1={27.5} x2={width} y2={27.5} />
        {Array.from(text, (char, index) => {
          const x = index * 5;
          const top = 27.5 - (char.charCodeAt(0) - 0x2580) * 3;
          // Round only the tops; every bar meets the same baseline.
          return <path key={index} d={`M${x} 27.5V${top + 0.75}Q${x} ${top} ${x + 0.75} ${top}H${x + 2.25}Q${x + 3} ${top} ${x + 3} ${top + 0.75}V27.5Z`} />;
        })}
      </svg>
    </span>
  );
}

function renderInline(text: string, keyPrefix: string, options: InlineOptions = LIVE_LINKS): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Every forward search from here reuses this scan, so hostile input (a
  // long run of `[` or backslashes) costs linear time, not quadratic.
  const scan = new InlineScan(text);
  let cursor = 0;
  let start = 0;
  let mathCount = 0;
  const flush = (end: number): void => {
    if (end <= start) return;
    const plain = text.slice(start, end).replace(/\\([\\`*$~])/g, "$1");
    let offset = 0;
    // Only scan plain text. Inline code and fenced blocks keep their source.
    for (const match of plain.matchAll(/[\u2581-\u2588]{3,}/gu)) {
      if (match.index > offset) nodes.push(plain.slice(offset, match.index));
      nodes.push(<InlineSparkline key={`${keyPrefix}-sparkline-${start}-${match.index}`} text={match[0]} />);
      offset = match.index + match[0].length;
    }
    if (offset < plain.length) nodes.push(plain.slice(offset));
  };
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "`" && !isEscaped(text, cursor)) {
      const code = inlineCodeAt(text, cursor, scan);
      if (code !== null) {
        flush(cursor);
        const file = !options.inertLinks ? ownValue(options.filePaths, code.text) : undefined;
        nodes.push(file ? fileLink(file, `${keyPrefix}-code-${cursor}`, options) : /^[▁-█]{3,}$/u.test(code.text)
          ? <InlineSparkline key={`${keyPrefix}-code-${cursor}`} text={code.text} />
          : <code key={`${keyPrefix}-code-${cursor}`} className="inline">{code.text}</code>);
        start = code.end; cursor = start; continue;
      }
    }
    const path = !options.inertLinks && !options.insideLink ? filePathAt(text, cursor) : null;
    const file = path === null ? undefined : ownValue(options.filePaths, path);
    if (file !== undefined) {
      flush(cursor);
      nodes.push(fileLink(file, `${keyPrefix}-file-${cursor}`, options));
      start = cursor + path!.length; cursor = start; continue;
    }
    // Only these characters open emphasis, a link or a URL, so only they
    // need the escape check.
    if ((char === "*" || char === "~" || char === "[" || char === "h") && !isEscaped(text, cursor)) {
      const delimiter = text.startsWith("**", cursor) ? "**" : text.startsWith("~~", cursor) ? "~~" : char === "*" ? "*" : null;
      if (delimiter) {
        const close = text.indexOf(delimiter, cursor + delimiter.length);
        if (close > cursor + delimiter.length) {
          flush(cursor);
          const children = renderInline(text.slice(cursor + delimiter.length, close), `${keyPrefix}-em-${cursor}`, options);
          const key = `${keyPrefix}-em-${cursor}`;
          nodes.push(delimiter === "**" ? <strong key={key}>{children}</strong> : delimiter === "~~" ? <del key={key}>{children}</del> : <em key={key}>{children}</em>);
          start = close + delimiter.length; cursor = start; continue;
        }
      }
      if (char === "[") {
        const link = markdownLinkAt(text, cursor, scan);
        if (link) {
          flush(cursor);
          const href = safeMarkdownHref(link.target);
          // A file:// address reads as the path it names, never as a link the system opens.
          const fileUrl = fileUrlPath(link.target);
          const localFile = options.onFileClick !== undefined && (fileUrl !== null || looksLikeFilePath(link.target));
          const resolvedFile = localFile ? ownValue(options.filePaths, fileUrl ?? link.target) : undefined;
          if (resolvedFile !== undefined) {
            nodes.push(fileLink(resolvedFile, `${keyPrefix}-link-${cursor}`, options));
          } else if (localFile || (fileUrl !== null && !options.inertLinks) || (options.onFileClick !== undefined && href?.startsWith("agenc-media:") === true)) {
            nodes.push(link.label);
          } else if (href === null && fileUrl === null) {
            nodes.push(text.slice(cursor, link.end));
          } else if (href === null || options.inertLinks || (options.look && !isWebPage(href))) {
            // Shows where the link points and never follows it: nothing to
            // click, nothing to focus, nothing to load. The chat's look opens
            // only an https page, inside Desktop (chatLinks.ts).
            nodes.push(
              <span key={`${keyPrefix}-link-${cursor}`} className="md-link-inert">
                {link.label === link.target ? null : <>{renderInline(link.label, `${keyPrefix}-label-${cursor}`, options)}{" "}</>}
                <span className="md-link-target">{link.label === link.target ? link.target : `(${link.target})`}</span>
              </span>,
            );
          } else if (options.look) {
            nodes.push(<a key={`${keyPrefix}-link-${cursor}`} href={href} onClick={openInDesktop} onAuxClick={openInDesktop}>{renderInline(link.label, `${keyPrefix}-label-${cursor}`, { ...options, insideLink: true })}</a>);
          } else {
            nodes.push(<a key={`${keyPrefix}-link-${cursor}`} href={href} target="_blank" rel="noreferrer noopener">{renderInline(link.label, `${keyPrefix}-label-${cursor}`, { ...options, insideLink: true })}</a>);
          }
          start = link.end; cursor = start; continue;
        }
      }
      const url = char === "h" && !options.insideLink ? bareUrlAt(text, cursor) : null;
      if (url) {
        flush(cursor);
        const href = safeMarkdownHref(url);
        if (options.inertLinks || href === null || (options.look && !isWebPage(href))) nodes.push(url);
        else {
          const visible = url.replace(/^https?:\/\/(?:www\.)?/i, "");
          const shown = visible.length > 48 ? `${visible.slice(0, 45)}…` : visible;
          nodes.push(options.look
            ? <a key={`${keyPrefix}-url-${cursor}`} href={href} title={url} onClick={openInDesktop} onAuxClick={openInDesktop}>{shown}</a>
            : <a key={`${keyPrefix}-url-${cursor}`} href={href} target="_blank" rel="noreferrer noopener" title={url}>{shown}</a>);
        }
        start = cursor + url.length; cursor = start; continue;
      }
    }
    const math = mathCount < 128 ? inlineMathAt(text, cursor, scan) : null;
    if (math) {
      flush(cursor);
      nodes.push(options.literalMath
        ? text.slice(cursor, math.end)
        : <MathEquation key={`${keyPrefix}-math-${cursor}`} source={math.text} />);
      mathCount += 1; start = math.end; cursor = start; continue;
    }
    cursor += 1;
  }
  flush(text.length);
  return nodes;
}

/** Cells of one pipe row, tolerating missing outer pipes and escaped ones. */
export function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|\s*$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());
}

type CellAlign = "left" | "center" | "right";

function cellAligns(rule: string): readonly CellAlign[] {
  return tableCells(rule).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

/** The alignment the author asked for with colons, or null where the rule has none. */
function ruleAligns(rule: string): readonly (CellAlign | null)[] {
  return tableCells(rule).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

const QUANTITY_NUMBER = String.raw`(?:\d{1,3}(?:[,\u00a0\u202f]\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+`;
const QUANTITY_UNIT = String.raw`%|‰|[x×]|[kKMBT]|bn|[KMGTP]i?B|B|USD|EUR|GBP|JPY|SOL|BTC|ETH|USDC`;
const DURATION_PART = String.raw`\d+(?:\.\d+)?\s?(?:ns|[µμu]s|ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)`;
/** Money, a count, a percentage, a size or a ratio: "$0.62", "106,963,429", "-4.5%", "64 KB", "27/30". */
const QUANTITY = new RegExp(String.raw`^[~≈<>≤≥]?\s?[+\-−±]?\s?(?:[$€£¥₹₩₽]\s?)?(?:${QUANTITY_NUMBER})\s?(?:${QUANTITY_UNIT})?$|^\d+(?:\.\d+)?\s?\/\s?\d+(?:\.\d+)?$`, "u");
/** A duration: "1h 33m 03s", "2.4 s", "350ms", "1:33:03". */
const DURATION = new RegExp(String.raw`^[~≈<>≤≥]?\s?(?:${DURATION_PART})(?:\s?${DURATION_PART})*$|^\d{1,3}:\d{2}(?::\d{2})?(?:\.\d+)?$`, "u");
/** What a number column holds where it has no value: nothing, a dash, "n/a". */
const NO_VALUE = /^(?:[-–—?…]|\.{3}|n\/?a|none|null)?$/i;

/** A cell's text without emphasis, code marks or escapes, as a number column is judged. */
function cellValue(cell: string): string {
  return cell.replace(/\\([\\`*_~$|])/g, "$1").replace(/\*\*|__|~~|[`*]/g, "").trim();
}

/**
 * Columns whose body cells all read as quantities (and at least one has a
 * value). They align right with tabular figures, their header too.
 */
export function numberColumns(rows: readonly (readonly string[])[], columns: number): readonly boolean[] {
  return Array.from({ length: columns }, (_, column) => {
    let values = 0;
    for (const row of rows) {
      const value = cellValue(row[column] ?? "");
      if (NO_VALUE.test(value)) continue;
      // No quantity is this long; the cap also bounds the patterns on hostile text.
      if (value.length > 40 || !(QUANTITY.test(value) || DURATION.test(value))) return false;
      values += 1;
    }
    return values > 0;
  });
}

/** One column's sort. Up, then down, then no sort (the rows' original order). */
export interface TableSort {
  readonly column: number;
  readonly direction: "up" | "down";
}

/** Header activation, by click or by Enter or Space on its button. A new column starts up. */
export function cycleTableSort(current: TableSort | null, column: number): TableSort | null {
  if (current?.column !== column) return { column, direction: "up" };
  if (current.direction === "up") return { column, direction: "down" };
  return null;
}

const DURATION_SCALE: Readonly<Record<string, number>> = {
  ns: 1e-9, us: 1e-6, µs: 1e-6, μs: 1e-6, ms: 1e-3,
  s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
  m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
  h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
  d: 86400, day: 86400, days: 86400,
  w: 604800, wk: 604800, wks: 604800, week: 604800, weeks: 604800,
};

/** Seconds for a duration cell numberColumns accepted, or null when it is not one. */
function durationSeconds(text: string): number | null {
  const body = text.replace(/^[~≈<>≤≥]?\s?/u, "");
  const clock = /^(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?$/u.exec(body);
  if (clock) {
    const fraction = clock[4] === undefined ? 0 : Number(`0.${clock[4]}`);
    const head = Number(clock[1]);
    const mid = Number(clock[2]);
    return clock[3] === undefined ? head * 60 + mid + fraction : head * 3600 + mid * 60 + Number(clock[3]) + fraction;
  }
  // Longer units first: `secs?` would otherwise swallow the start of "seconds".
  const part = /(\d+(?:\.\d+)?)\s?(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|ns|[µμu]s|ms|[smhdw])/gu;
  let total = 0;
  let cursor = 0;
  for (const match of body.matchAll(part)) {
    if (!/^\s?$/u.test(body.slice(cursor, match.index))) return null;
    const scale = DURATION_SCALE[match[2] ?? ""];
    if (scale === undefined || !Number.isFinite(Number(match[1]))) return null;
    total += Number(match[1]) * scale;
    cursor = (match.index ?? 0) + match[0].length;
  }
  return cursor === body.length && cursor > 0 ? total : null;
}

/** The magnitude numberColumns saw: the written number, with size and duration units applied. */
function numericValue(cell: string): number | null {
  const text = cellValue(cell);
  if (text.length > 40 || NO_VALUE.test(text)) return null;
  if (DURATION.test(text)) return durationSeconds(text);
  if (!QUANTITY.test(text)) return null;
  const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/u.exec(text);
  if (ratio) {
    const den = Number(ratio[2]);
    return den === 0 ? null : Number(ratio[1]) / den;
  }
  let rest = text.replace(/^[~≈<>≤≥]\s?/u, "");
  let sign = 1;
  const signed = /^([+\-−±])\s?/u.exec(rest);
  if (signed) {
    if (signed[1] === "-" || signed[1] === "−") sign = -1;
    rest = rest.slice(signed[0].length);
  }
  rest = rest.replace(/^[$€£¥₹₩₽]\s?/u, "");
  const match = /^(?:(?:\d{1,3}(?:[,\u00a0\u202f]\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)/iu.exec(rest);
  if (!match) return null;
  const value = Number(match[0].replace(/[,\u00a0\u202f]/g, ""));
  if (!Number.isFinite(value)) return null;
  const unit = rest.slice(match[0].length).trim();
  const bytes = /^([KMGTP])(i)?B$/u.exec(unit);
  const power = bytes ? { K: 1, M: 2, G: 3, T: 4, P: 5 }[bytes[1] as "K" | "M" | "G" | "T" | "P"] : undefined;
  const scale = unit === "" || unit === "%" || unit === "‰" || unit === "x" || unit === "×"
    || /^(?:USD|EUR|GBP|JPY|SOL|BTC|ETH|USDC)$/u.test(unit) ? 1
    : unit === "k" || unit === "K" ? 1e3
      : unit === "M" ? 1e6
        : unit === "B" || unit === "bn" ? 1e9
          : unit === "T" ? 1e12
            : power === undefined ? null : (bytes?.[2] ? 1024 : 1000) ** power;
  return scale === null ? null : sign * value * scale;
}

/**
 * Original row indexes in the order a header asks for. Missing number cells
 * stay last either way, and ties keep the order the answer wrote.
 */
export function tableRowOrder(
  rows: readonly (readonly string[])[],
  sort: TableSort | null,
  numeric: readonly boolean[],
): readonly number[] {
  const order = rows.map((_, index) => index);
  if (sort === null) return order;
  const numericColumn = numeric[sort.column] === true;
  order.sort((left, right) => {
    const compared = compareTableCells(rows[left]?.[sort.column] ?? "", rows[right]?.[sort.column] ?? "", numericColumn, sort.direction);
    return compared === 0 ? left - right : compared;
  });
  return order;
}

function compareTableCells(left: string, right: string, numeric: boolean, direction: "up" | "down"): number {
  if (numeric) {
    const a = numericValue(left);
    const b = numericValue(right);
    if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
    if (a === b) return 0;
    const order = a < b ? -1 : 1;
    return direction === "up" ? order : -order;
  }
  const a = cellValue(left);
  const b = cellValue(right);
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 0 : a.length === 0 ? 1 : -1;
  if (a === b) return 0;
  const order = a < b ? -1 : 1;
  return direction === "up" ? order : -order;
}

/** A markdown table as CSV: marks dropped, then the same quoting as displayTableCsv. */
export function markdownTableCsv(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  columns?: number,
): string {
  let width = columns ?? header.length;
  if (columns === undefined) for (const row of rows) if (row.length > width) width = row.length;
  if (width === 0) return "";
  const labels = Array.from({ length: width }, (_, index) => cellValue(header[index] ?? ""));
  const records = rows.map((row) => {
    const record: Record<string, string> = {};
    for (let index = 0; index < width; index += 1) record[`c${index}`] = cellValue(row[index] ?? "");
    return record;
  });
  const table: DisplayTable = {
    version: 1,
    title: "Table",
    columns: labels.map((label, index) => ({ key: `c${index}`, label })),
    rows: records,
  };
  return displayTableCsv(table);
}

function copyTableCsv(text: string, onCopied: () => void): void {
  const write = window.agenc?.clipboardWrite;
  if (!write) return;
  void write(text).then(() => onCopied()).catch(() => {});
}

function CopyCsvButton({ text }: { readonly text: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" onClick={() => copyTableCsv(text, () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    })}>{copied ? "Copied" : "Copy CSV"}</button>
  );
}

/**
 * Every row is padded out to the widest row's column count, so a table
 * with a wide header but narrow body rows multiplies far past what its
 * source suggests: an 800-column header over 800 near-empty rows is a few
 * kilobytes of Markdown but 640,000 <td> elements, which took 1.45s to
 * render. Rendering stays under 100ms at this cell count regardless of
 * the table's shape (wide, tall or square), which comfortably covers
 * ordinary tables; past it nothing built from the table is worth reading
 * anyway, so the source renders as text instead.
 *
 * The cap covers every table in one message together. Twenty tables just
 * under it each came to 796,000 cells from 20 KB of text and took 1.75s.
 */
const TABLE_MAX_CELLS = 40_000;

/** Cells the rest of one message's tables may still build. */
interface TableBudget {
  remaining: number;
}

interface MarkdownGrid {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly order: readonly number[];
  readonly columns: number;
  readonly hasHeader: boolean;
  readonly alignOf: (column: number) => CellAlign;
  readonly classOf: (column: number, text?: string) => string | undefined;
  readonly keyPrefix: string;
  readonly start: number;
  readonly options: InlineOptions;
  /** Set on the large view, where each header is a button. The inline table leaves this off. */
  readonly sort?: TableSort | null;
  readonly onSort?: (column: number) => void;
}

function markdownGrid({
  header, rows, order, columns, hasHeader, alignOf, classOf, keyPrefix, start, options, sort = null, onSort,
}: MarkdownGrid): ReactNode {
  const sortable = onSort !== undefined;
  return (
    <table>
      {(hasHeader || sortable) && (
        <thead>
          <tr>
            {Array.from({ length: columns }, (_, column) => {
              const label = header[column] ?? "";
              const plain = cellValue(label);
              const direction = sort?.column === column ? sort.direction : null;
              return (
                <th key={column} className={classOf(column)} style={{ textAlign: alignOf(column) }}
                  scope={sortable ? "col" : undefined}
                  aria-sort={sortable ? direction === "up" ? "ascending" : direction === "down" ? "descending" : "none" : undefined}>
                  {sortable ? (
                    <button type="button" className="md-sort" onClick={() => onSort(column)}
                      aria-label={plain.length === 0 ? `Sort column ${column + 1}` : undefined}>
                      {plain}
                      {direction !== null && <span aria-hidden="true">{direction === "up" ? " ↑" : " ↓"}</span>}
                    </button>
                  ) : renderInline(label, `${keyPrefix}-th-${start}-${column}`, options)}
                </th>
              );
            })}
          </tr>
        </thead>
      )}
      <tbody>
        {order.map((source) => {
          const row = rows[source] ?? [];
          return (
            <tr key={source}>
              {Array.from({ length: columns }, (_, column) => (
                <td key={column} className={classOf(column, row[column] ?? "")} style={{ textAlign: alignOf(column) }}>
                  {renderInline(row[column] ?? "", `${keyPrefix}-td-${start}-${source}-${column}`, options)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The large table, opened like a picture (PictureViewer): a modal dialog, Escape
 * cancels it, and focus returns to the Open button that opened it.
 */
function TableViewer({
  header, rows, columns, numeric, alignOf, classOf, keyPrefix, start, options, opener, onClose,
}: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly columns: number;
  readonly numeric: readonly boolean[];
  readonly alignOf: (column: number) => CellAlign;
  readonly classOf: (column: number, text?: string) => string | undefined;
  readonly keyPrefix: string;
  readonly start: number;
  readonly options: InlineOptions;
  readonly opener: { readonly current: HTMLButtonElement | null };
  readonly onClose: () => void;
}): ReactNode {
  useBrowserSuspension(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [sort, setSort] = useState<TableSort | null>(null);
  const order = tableRowOrder(rows, sort, numeric);
  const shown = order.map((index) => rows[index] ?? []);
  useEffect(() => {
    const element = dialog.current;
    const returnFocus = opener.current;
    element?.showModal();
    closeButton.current?.focus();
    return () => {
      element?.close();
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [opener]);
  return createPortal(
    <dialog className="tl-viewer md-table-view" ref={dialog} aria-label="Table"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className="tl-viewer-bar">
        <strong className="tl-viewer-title">Table</strong>
        <CopyCsvButton text={markdownTableCsv(header, shown, columns)} />
        <button type="button" ref={closeButton} title="Close (Esc)" aria-label="Close table" onClick={onClose}>close</button>
      </header>
      <div className="md-table-view-body" tabIndex={0} aria-label="Table contents">
        {markdownGrid({
          header, rows, order, columns, hasHeader: true, alignOf, classOf, keyPrefix, start, options, sort, onSort: (column) => setSort((current) => cycleTableSort(current, column)),
        })}
      </div>
    </dialog>,
    document.body,
  );
}

/** Copy and Open under one answer table. Open's button is where Escape puts focus back. */
function TableActions({
  header, rows, columns, numeric, alignOf, classOf, keyPrefix, start, options,
}: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly columns: number;
  readonly numeric: readonly boolean[];
  readonly alignOf: (column: number) => CellAlign;
  readonly classOf: (column: number, text?: string) => string | undefined;
  readonly keyPrefix: string;
  readonly start: number;
  readonly options: InlineOptions;
}): ReactNode {
  const openButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="md-table-actions">
      <CopyCsvButton text={markdownTableCsv(header, rows, columns)} />
      <button type="button" ref={openButton} onClick={() => setOpen(true)}>Open</button>
      {open && (
        <TableViewer header={header} rows={rows} columns={columns} numeric={numeric}
          alignOf={alignOf} classOf={classOf} keyPrefix={`${keyPrefix}-view`} start={start} options={options}
          opener={openButton} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

function renderTable(
  lines: readonly string[],
  start: number,
  keyPrefix: string,
  options: InlineOptions,
  budget: TableBudget,
): { readonly node: ReactNode; readonly next: number } {
  const header = tableCells(lines[start] ?? "");
  const aligns = cellAligns(lines[start + 1] ?? "");
  const rows: string[][] = [];
  // The widest row so far, kept as rows arrive: spreading every row's
  // length into Math.max overflowed the stack on 130,000 rows.
  let columns = Math.max(header.length, aligns.length);
  let overBudget = columns > budget.remaining;
  let cursor = start + 2;
  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";
    if (line.trim().length === 0 || !line.includes("|")) break;
    // Once over the budget, only find where the table ends.
    if (!overBudget) {
      const row = tableCells(line);
      rows.push(row);
      if (row.length > columns) columns = row.length;
      overBudget = columns * (rows.length + 1) > budget.remaining;
    }
    cursor += 1;
  }
  // Past the budget, show the table's exact source instead of building a
  // grid nobody can use anyway; every character of it still reaches the page.
  if (overBudget) {
    return {
      next: cursor,
      node: <CodeBlock key={`${keyPrefix}-table-${start}`} code={lines.slice(start, cursor).join("\n")} plain />,
    };
  }
  budget.remaining -= columns * (rows.length + 1);
  // The look right-aligns number columns unless the author's rule says otherwise.
  const numbers = options.look ? numberColumns(rows, columns) : null;
  const asked = options.look ? ruleAligns(lines[start + 1] ?? "") : null;
  const alignOf = (column: number): CellAlign =>
    numbers === null ? aligns[column] ?? "left" : asked?.[column] ?? (numbers[column] ? "right" : "left");
  // The look keeps a cell that is one short word (an id, a region, a date) on one line: a squeezed
  // table broke "eu-west-1" at its hyphen.
  const classOf = (column: number, text = ""): string | undefined => {
    if (numbers?.[column]) return "md-num";
    return options.look && text.length > 0 && text.length <= 24 && !/\s/.test(text) ? "md-word" : undefined;
  };
  // A stats table often ships with an empty header row; an empty band on
  // top reads as a rendering fault, so drop it. The large view still offers
  // a header so those columns can be sorted.
  const hasHeader = header.some((cell) => cell.length > 0);
  const grid = markdownGrid({
    header, rows, order: rows.map((_, index) => index), columns, hasHeader, alignOf, classOf, keyPrefix, start, options,
  });
  return {
    next: cursor,
    // The look scrolls the table in an inner box (its edges fade), inside the column; the outer keeps
    // its class, which the stream motion counts as one block. Copy and Open live in that block, but
    // not in its counted text (TableActions is a component, so the stream length stays the cells).
    node: options.look ? (
      <div className="md-table-wrap" key={`${keyPrefix}-table-${start}`}>
        <div className="md-table-scroll">{grid}</div>
        <TableActions header={header} rows={rows} columns={columns} numeric={numbers ?? []}
          alignOf={alignOf} classOf={classOf} keyPrefix={keyPrefix} start={start} options={options} />
      </div>
    ) : (
      <div className="md-table-wrap" key={`${keyPrefix}-table-${start}`}>
        {grid}
      </div>
    ),
  };
}

/** A list in the look, nested by indentation: each item holds its own sublists. */
interface NestedList {
  readonly indent: number;
  readonly ordered: boolean;
  readonly start: number;
  readonly items: NestedItem[];
}

interface NestedItem {
  readonly key: string;
  readonly task: RegExpExecArray | null;
  readonly content: ReactNode[];
  readonly lists: NestedList[];
}

function renderNestedList(list: NestedList, key: string): ReactNode {
  const items = list.items.map((item) => (
    <li key={item.key} className={item.task ? "md-task" : undefined}>
      {item.task && <input type="checkbox" disabled checked={item.task[1] !== " "} aria-label={item.task[2]} />}
      {item.content}
      {item.lists.map((child, index) => renderNestedList(child, `${item.key}-l-${index}`))}
    </li>
  ));
  return list.ordered
    ? <ol key={key} {...(list.start !== 1 ? { start: list.start } : {})}>{items}</ol>
    : <ul key={key}>{items}</ul>;
}

/** An item opens a sublist when it sits at least this many columns right of its list (a tab is four). */
const NESTED_INDENT = 2;

function renderTextBlock(
  text: string,
  keyPrefix: string,
  options: InlineOptions,
  tables: TableBudget,
): ReactNode[] {
  const lines = text.split("\n");
  const nodes: ReactNode[] = [];
  let listItems: ReactNode[] = [];
  let listOrdered = false;
  let listStart = 1;
  // The look's lists: the outermost one and the path to the list the last item went into.
  let nested: NestedList | null = null;
  let openLists: NestedList[] = [];
  let paragraph: string[] = [];
  let index = 0;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    nodes.push(
      <p key={`${keyPrefix}-p-${index++}`}>
        {renderInline(paragraph.join("\n"), `${keyPrefix}-p-${index}`, options)}
      </p>,
    );
    paragraph = [];
  };
  const flushList = (): void => {
    if (nested !== null) {
      nodes.push(renderNestedList(nested, `${keyPrefix}-l-${index++}`));
      nested = null;
      openLists = [];
      return;
    }
    if (listItems.length === 0) return;
    const items = listItems;
    listItems = [];
    nodes.push(
      listOrdered ? (
        // The timeline keeps a list's own first number (a code block between items starts a new list).
        <ol key={`${keyPrefix}-l-${index++}`} {...(options.taskLists && listStart !== 1 ? { start: listStart } : {})}>{items}</ol>
      ) : (
        <ul key={`${keyPrefix}-l-${index++}`}>{items}</ul>
      ),
    );
  };

  for (let cursor = 0; cursor < lines.length; cursor += 1) {
    const line = lines[cursor] ?? "";
    if (line.trim().length === 0) {
      flushParagraph();
      flushList();
      continue;
    }
    if (isTableAt(lines, cursor)) {
      flushParagraph();
      flushList();
      const table = renderTable(lines, cursor, `${keyPrefix}-${index++}`, options, tables);
      nodes.push(table.node);
      cursor = table.next - 1;
      continue;
    }
    if (markdownLine.horizontalRule.test(line)) {
      flushParagraph();
      flushList();
      nodes.push(<hr key={`${keyPrefix}-hr-${index++}`} />);
      continue;
    }
    const heading = markdownLine.heading.exec(line);
    if (heading !== null) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      const content = renderInline(heading[2], `${keyPrefix}-h-${index}`, options);
      nodes.push(
        level === 1 ? (
          <h1 key={`${keyPrefix}-h-${index++}`}>{content}</h1>
        ) : level === 2 ? (
          <h2 key={`${keyPrefix}-h-${index++}`}>{content}</h2>
        ) : level === 3 ? (
          <h3 key={`${keyPrefix}-h-${index++}`}>{content}</h3>
        ) : (
          <h4 key={`${keyPrefix}-h-${index++}`}>{content}</h4>
        ),
      );
      continue;
    }
    const bullet = markdownLine.bullet.exec(line);
    const ordered = markdownLine.ordered.exec(line);
    if (bullet !== null || ordered !== null) {
      flushParagraph();
      const content = bullet?.[1] ?? ordered?.[1] ?? "";
      if (options.look) {
        const indent = (/^\s*/.exec(line)?.[0] ?? "").replace(/\t/g, "    ").length;
        const list = (): NestedList => ({
          indent,
          ordered: ordered !== null,
          start: ordered !== null ? Number(/^\s*(\d+)/.exec(line)?.[1] ?? 1) : 1,
          items: [],
        });
        if (nested === null) {
          nested = list();
          openLists = [nested];
        } else {
          while (openLists.length > 1 && indent < openLists[openLists.length - 1]!.indent) openLists.pop();
          const current = openLists[openLists.length - 1]!;
          const parent = current.items[current.items.length - 1];
          if (parent !== undefined && indent >= current.indent + NESTED_INDENT) {
            const sublist = list();
            parent.lists.push(sublist);
            openLists.push(sublist);
          }
        }
        const task = options.taskLists ? /^\[([ xX])\]\s+(.*)$/.exec(content) : null;
        const key = `${keyPrefix}-li-${index++}`;
        openLists[openLists.length - 1]!.items.push({
          key,
          task,
          content: renderInline(task?.[2] ?? content, `${keyPrefix}-li-${index}`, options),
          lists: [],
        });
        continue;
      }
      if (listItems.length === 0) {
        listOrdered = ordered !== null;
        listStart = ordered !== null ? Number(/^\s*(\d+)/.exec(line)?.[1] ?? 1) : 1;
      }
      const task = options.taskLists ? /^\[([ xX])\]\s+(.*)$/.exec(content) : null;
      listItems.push(
        <li key={`${keyPrefix}-li-${index++}`} className={task ? "md-task" : undefined}>
          {task && <input type="checkbox" disabled checked={task[1] !== " "} aria-label={task[2]} />}
          {renderInline(task?.[2] ?? content, `${keyPrefix}-li-${index}`, options)}
        </li>,
      );
      continue;
    }
    const quote = markdownLine.quote.exec(line);
    if (quote !== null) {
      flushParagraph();
      flushList();
      nodes.push(
        <blockquote key={`${keyPrefix}-q-${index++}`}>
          {renderInline(quote[1], `${keyPrefix}-q-${index}`, options)}
        </blockquote>,
      );
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return nodes;
}

/**
 * How far a live message may reveal on the next frame. Streamed text lands
 * in bursts; the reveal follows at a steady pace instead, taking a fixed
 * share of the backlog each frame (sixty characters flow in over about a
 * dozen frames), never fewer than two characters so a slow model still
 * shows each token as it arrives, and never trailing the model by more than
 * a long paragraph.
 */
export function nextRevealLength(shown: number, target: number): number {
  if (target <= shown) return target;
  const backlog = target - shown;
  const step = Math.max(2, Math.ceil(backlog * 0.16), backlog - 600);
  return Math.min(target, shown + step);
}

/** The text a live message shows right now: paced while it streams, the
 *  whole thing the moment it is not live (or motion is reduced). */
function useSmoothText(target: string, live: boolean): string {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const current = shownRef.current;
    if (!live || reduced || !target.startsWith(current)) {
      shownRef.current = target;
      setShown(target);
      return undefined;
    }
    if (target.length === current.length) return undefined;
    let frame = 0;
    const step = (): void => {
      const next = target.slice(
        0,
        nextRevealLength(shownRef.current.length, target.length),
      );
      shownRef.current = next;
      setShown(next);
      if (next.length < target.length) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [target, live]);
  return live ? shown : target;
}

interface MarkdownProps {
  readonly text: string;
  /** Still streaming: pace the reveal and let new blocks rise in. */
  readonly live?: boolean;
  /** Approval previews: links show their target as text and never open. */
  readonly inertLinks?: boolean;
  /**
   * Approval previews: math, charts and diagrams show their whole source as
   * code. Their rendered forms cap what they draw, which could hide text.
   */
  readonly literalRich?: boolean;
  readonly runSessionId?: string;
  readonly runMessageId?: string;
  readonly runPlatform?: string;
  readonly terminalAvailable?: boolean;
  readonly runShells?: Record<string, { available: boolean; reason?: string }>;
  /** The enclosing turn has finished; earlier assistant messages can be static while it streams. */
  readonly runTurnComplete?: boolean;
  readonly filePaths?: Readonly<Record<string, ResolvedMessagePath>>;
  readonly onFileClick?: (path: ResolvedMessagePath) => void;
}
type RichProps = Pick<MarkdownProps, "runSessionId" | "runMessageId" | "runPlatform" | "terminalAvailable" | "runShells" | "runTurnComplete" | "literalRich" | "inertLinks">;

function renderRichBlock(block: RichTextBlock, index: number, live: boolean, incremental: boolean,
  { runSessionId, runMessageId, runPlatform, terminalAvailable, runShells, runTurnComplete = true, literalRich, inertLinks }: RichProps): ReactNode {
  const key = `b-${index}`;
  const language = block.lang?.toLowerCase();
  const math = block.type === "math" || language === "math" || language === "latex" || language === "tex";
  const visual = math || language === "chart" || language === "mermaid" || language === "diagram" || language === "model";
  if (visual && !block.complete) return live ? (
    <div className={language === "chart" ? "rich-chart rich-chart-pending" : "rich-content-pending"} key={key} role="status">
      {math ? "Receiving equation…" : "Receiving visualization…"}
      <details><summary>Source{block.text.length > 16000 ? " (preview truncated)" : ""}</summary><pre>{block.text.slice(0, 16000)}</pre></details>
    </div>
  ) : <CodeBlock key={key} code={block.text} lang={block.lang ?? "tex"} />;
  if (literalRich && visual) return <CodeBlock key={key} code={block.text} lang={block.lang ?? "tex"} />;
  if (math) return <MathEquation key={key} source={block.text} display />;
  if (language === "chart") {
    let chart: unknown;
    try { chart = JSON.parse(block.text); } catch { /* render a bounded source error */ }
    if (chart && typeof chart === "object" && !Array.isArray(chart)
      && (chart as { version?: unknown; kind?: unknown }).version === 1
      && (chart as { kind?: unknown }).kind === "timeseries") return <FinancialChart key={key} source={block.text} />;
    return <RichChart key={key} source={block.text} />;
  }
  if (language === "mermaid" || language === "diagram" || language === "model") return <RichDiagram key={key} source={block.text} language={language} />;
  return <CodeBlock key={incremental ? key : `${key}:${block.text}`} streamingCode={incremental && live && !block.complete} code={block.text} lang={block.lang}
    {...(!inertLinks && !literalRich && block.complete ? { runSessionId, runKey: `${runSessionId}:${runMessageId}:${index}:${block.text}`,
      runPlatform, terminalAvailable, runShells, allowRun: !live && runTurnComplete } : {})} />;
}

function MarkdownContent({ text, live = false, inertLinks = false, literalRich = false, filePaths, onFileClick, ...run }: MarkdownProps): ReactNode {
  const shown = useSmoothText(text, live);
  const tables = { remaining: TABLE_MAX_CELLS };
  const look = useProseLook();
  const options = { taskLists: useContext(TimelineAnswerContext), inertLinks, literalMath: literalRich, filePaths, onFileClick, look };
  return <div className={live ? "md live" : "md"}>{splitRichTextBlocks(shown).map((block, i) =>
    block.type === "text" ? renderTextBlock(block.text, `b-${i}`, options, tables)
      : renderRichBlock(block, i, live, false, { ...run, inertLinks, literalRich }))}</div>;
}

const StreamRichBlock = memo(function StreamRichBlock(props: RichProps & RichTextBlock & {
  index: number; live: boolean;
}) {
  return renderRichBlock(props, props.index, props.live, true, props);
});

interface CachedProse {
  readonly text: string;
  readonly options: InlineOptions;
  readonly before: number;
  readonly after: number;
  readonly nodes: ReactNode[];
}

function StreamingMarkdown({ text: target, live = false, inertLinks = false, literalRich = false, filePaths, onFileClick, ...run }: MarkdownProps) {
  // The motion system paces bursts at word ends and fades new words in (AGENC_DESKTOP_TIMELINE=1).
  const motion = live && motionEnabled() && !reducedMotion();
  const text = useWordReveal(target, motion);
  const [, tick] = useState(0);
  const committed = useRef<{ stream: MarkdownStream; prose: (CachedProse | undefined)[]; fresh: Map<number, FreshBlock> } | null>(null);
  const stream = useMemo(() => parseMarkdownStream(text, committed.current?.stream), [text]);
  const fresh = new Map<number, FreshBlock>();
  const now = motion ? performance.now() : 0;
  const taskLists = useContext(TimelineAnswerContext);
  const look = useProseLook();
  const options = useMemo(() => ({ taskLists, inertLinks, literalMath: literalRich, filePaths, onFileClick, look }),
    [taskLists, inertLinks, literalRich, filePaths, onFileClick, look]);
  const tables = { remaining: TABLE_MAX_CELLS };
  const prose: (CachedProse | undefined)[] = [];
  const children = stream.blocks.map((block, i) => {
    if (block.type !== "text") {
      // Closed code needs only the turn-complete bit to enable its Run button.
      return <StreamRichBlock key={i} {...block} index={i} live={!block.complete && live}
        {...run} runTurnComplete={!live && run.runTurnComplete !== false} inertLinks={inertLinks} literalRich={literalRich} />;
    }
    const cached = committed.current?.prose[i];
    const before = tables.remaining;
    let nodes: ReactNode[];
    if (cached?.text === block.text && cached.options === options && cached.before === before) {
      prose[i] = cached;
      tables.remaining = cached.after;
      nodes = cached.nodes;
    } else {
      nodes = renderTextBlock(block.text, `b-${i}`, options, tables);
      prose[i] = { text: block.text, options, before, after: tables.remaining, nodes };
    }
    if (!motion) return nodes;
    const previous = committed.current?.fresh.get(i);
    // Text already on screen when the answer first renders arrives as one burst too.
    const length = previous !== undefined && cached?.nodes === nodes ? previous.length : renderedLength(nodes);
    const state = nextBursts(previous, length, now);
    if (state.bursts.length > 0 || previous !== undefined) fresh.set(i, state);
    return wrapFresh(nodes, state.bursts, now);
  });
  // The stream paused mid-fade: finish the fade at about 30 Hz until it is done.
  const stillFading = motion && [...fresh.values()].some(block => fading(block.bursts, now));
  useEffect(() => {
    if (!stillFading) return undefined;
    const timer = window.setTimeout(() => tick(n => n + 1), 33);
    return () => window.clearTimeout(timer);
  });
  // A discarded concurrent render must never advance the next render's cache.
  useLayoutEffect(() => { committed.current = { stream, prose, fresh }; });
  return <div className={live ? "md live" : "md"}>{children}</div>;
}

/** A malformed message must never unmount the conversation or app shell. */
export function Markdown({ incremental, ...props }: MarkdownProps & { readonly incremental?: boolean }): ReactNode {
  return <MessageErrorBoundary key={JSON.stringify([props.runSessionId, props.runMessageId])}>
    {incremental ? <StreamingMarkdown {...props} /> : <MarkdownContent {...props} />}
  </MessageErrorBoundary>;
}
