/**
 * New words in a streaming answer fade from faint to full ink where they
 * land (AGENC_DESKTOP_TIMELINE=1). The rendered prose of a block is walked
 * as text, and the stretch that arrived in each burst is wrapped in one
 * `.md-fresh` span keyed by where that burst starts, so a span keeps its
 * node while later words join after it. Bursts close together share a span.
 * A burst whose fade is over is unwrapped. Tables and code keep their own
 * single block entrance and are counted, never wrapped.
 *
 * The fade is not a CSS animation: an animated inline span needs a
 * main-thread frame on every display refresh, which with a large diff open
 * cost a tenth more main-thread time than the build without it. The span's
 * opacity is set from its age at each render instead, so it steps at the
 * stream's own update rate and adds no frames (StreamingMarkdown ticks it
 * only while the stream pauses mid-fade).
 */
import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from "react";

import { MOTION } from "./motion.js";

export interface FreshBurst {
  /** Offset into the block's rendered text where the burst starts. */
  readonly start: number;
  /** performance.now() when it arrived. */
  readonly at: number;
}

export interface FreshBlock {
  /** Rendered text length at the last commit. */
  readonly length: number;
  readonly bursts: readonly FreshBurst[];
}

const UNWRAPPED = new Set(["table", "pre", "code", "svg"]);

/** The rendered length of prose nodes: every string leaf inside host elements. */
export function renderedLength(nodes: ReactNode): number {
  let total = 0;
  const visit = (node: ReactNode): void => {
    if (typeof node === "string") { total += node.length; return; }
    if (typeof node === "number") { total += String(node).length; return; }
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (isValidElement(node) && typeof node.type === "string") {
      visit((node.props as { children?: ReactNode }).children);
    }
  };
  visit(nodes);
  return total;
}

/**
 * The block's bursts after this render: a new one when the text grew and
 * the last burst is older than the grouping window, expired ones dropped,
 * any that start past a shrunk text cut.
 */
export function nextBursts(previous: FreshBlock | undefined, length: number, now: number): FreshBlock {
  const bursts = (previous?.bursts ?? [])
    .filter(burst => burst.start < length);
  const grew = length > (previous?.length ?? 0);
  const last = bursts[bursts.length - 1];
  if (grew && (last === undefined || now - last.at > MOTION.textGroup)) {
    bursts.push({ start: previous?.length ?? 0, at: now });
  }
  // A burst's region ends where the next starts; only the oldest regions can expire.
  while (bursts.length > 0 && now - bursts[0]!.at > MOTION.text + 120) bursts.shift();
  return { length, bursts };
}

/** Where a new word's ink starts: faint, never a blank gap. */
export const FRESH_FLOOR = 0.14;

/** A burst's ink at `age` ms: an ease-out from faint to full over MOTION.text. */
export function freshOpacity(age: number): number {
  const t = Math.min(1, Math.max(0, age / MOTION.text));
  return Math.round((FRESH_FLOOR + (1 - FRESH_FLOOR) * (1 - (1 - t) ** 3)) * 1000) / 1000;
}

/** True while any burst is still fading. */
export function fading(bursts: readonly FreshBurst[], now: number): boolean {
  return bursts.some(burst => now - burst.at < MOTION.text);
}

/** Wraps each live burst's text in a `.md-fresh` span at its current ink. */
export function wrapFresh(nodes: ReactNode[], bursts: readonly FreshBurst[], now: number = Number.POSITIVE_INFINITY): ReactNode[] {
  if (bursts.length === 0) return nodes;
  let offset = 0;
  const first = bursts[0]!.start;
  const burstAt = (position: number): number => {
    let index = -1;
    for (let i = 0; i < bursts.length && bursts[i]!.start <= position; i++) index = i;
    return index;
  };
  const splitText = (text: string): ReactNode => {
    const start = offset;
    const end = offset + text.length;
    offset = end;
    if (end <= first) return text;
    const parts: ReactNode[] = [];
    let cursor = start;
    if (cursor < first) { parts.push(text.slice(0, first - start)); cursor = first; }
    while (cursor < end) {
      const index = burstAt(cursor);
      const next = index + 1 < bursts.length ? Math.min(end, bursts[index + 1]!.start) : end;
      const piece = text.slice(cursor - start, next - start);
      const burst = bursts[index]!;
      const opacity = freshOpacity(now - burst.at);
      parts.push(createElement("span", { className: "md-fresh", key: `f-${burst.start}`, style: opacity < 1 ? { opacity } : undefined }, piece));
      cursor = next;
    }
    // Always an array once fresh: a span must keep its slot as words join after it.
    return parts;
  };
  const visit = (node: ReactNode): ReactNode => {
    if (typeof node === "string") return splitText(node);
    if (typeof node === "number") return splitText(String(node));
    if (Array.isArray(node)) return node.map(visit);
    if (!isValidElement(node) || typeof node.type !== "string") return node;
    const element = node as ReactElement<{ children?: ReactNode; className?: string }>;
    const children = element.props.children;
    if (UNWRAPPED.has(element.type as string) || element.props.className === "md-table-wrap") {
      offset += renderedLength(children);
      return node;
    }
    if (children === undefined || children === null) return node;
    const before = offset;
    if (offset + renderedLength(children) <= first) {
      offset += renderedLength(children);
      return node;
    }
    offset = before;
    const walked = Array.isArray(children) ? children.map(visit) : visit(children);
    return cloneElement(element, undefined, walked);
  };
  return nodes.map(visit);
}
