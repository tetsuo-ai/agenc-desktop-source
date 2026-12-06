import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface PromptNavigationHarnessResult {
  readonly wide: {
    readonly railVisible: boolean;
    readonly promptCount: number;
    readonly markerCount: number;
    readonly markerIds: readonly string[];
    readonly previewTitle: string;
    readonly previewPosition: string;
    readonly previewBody: string;
    readonly previewVisible: boolean;
    readonly transcriptClientWidth: number;
    readonly transcriptScrollWidth: number;
    readonly shellClientWidth: number;
    readonly shellScrollWidth: number;
  };
  readonly navigation: {
    readonly targetId: string;
    readonly behavior: string | null;
    readonly block: string | null;
    readonly inline: string | null;
    readonly alignedDelta: number;
    readonly animationTargetId: string;
    readonly animationDuration: number | null;
    readonly animationEasing: string | null;
    readonly reducedMotion: boolean;
    readonly animationKeyframes: readonly {
      readonly backgroundColor?: string;
      readonly offset?: number;
    }[];
    readonly active: boolean;
    readonly activeColor: string;
    readonly symbolWidth: string;
  };
  readonly narrow: {
    readonly railVisible: boolean;
    readonly transcriptClientWidth: number;
    readonly transcriptScrollWidth: number;
    readonly shellClientWidth: number;
    readonly shellScrollWidth: number;
    readonly documentClientWidth: number;
    readonly documentScrollWidth: number;
  };
  readonly keyboard: {
    readonly focusIds: readonly string[];
    readonly movementNavigations: number;
    readonly activations: readonly { readonly targetId: string; readonly behavior: string }[];
    readonly focusVisible: boolean;
    readonly outlineStyle: string;
    readonly focusSymbolWidth: string;
    readonly focusColor: string;
    readonly focusBackground: string;
    readonly previewPosition: string;
  };
  readonly drag: {
    readonly belowThresholdCalls: number;
    readonly clickBehavior: string;
    readonly calls: readonly { readonly targetId: string; readonly behavior: string }[];
    readonly scrubbing: boolean;
    readonly previewVisible: boolean;
    readonly callsBeforeRelease: number;
    readonly callsAfterRelease: number;
  };
  readonly themes: readonly {
    readonly theme: string;
    readonly inactiveWidth: string;
    readonly activeWidth: string;
    readonly symbolHeight: string;
    readonly symbolTransform: string;
    readonly symbolStrokeWidth: string;
    readonly symbolStrokeLinecap: string;
    readonly markerColor: string;
    readonly focalWidth: string;
    readonly focalSymbolOpacity: string;
    readonly focalBackground: string;
    readonly focalDecoration: string;
    readonly numberCount: number;
    readonly previewPosition: string;
  }[];
  readonly dense: {
    readonly markerCount: number;
    readonly promptCountVariable: string;
    readonly railWidth: number;
    readonly railHeight: number;
    readonly railLeft: number;
    readonly railCenterOffset: number;
    readonly maximumHeight: number;
    readonly rowHeight: number;
    readonly listClientHeight: number;
    readonly listScrollHeight: number;
    readonly listScrollTop: number;
    readonly firstInsideList: boolean;
    readonly lastInsideList: boolean;
    readonly glyphsInsideRows: boolean;
    readonly nonOverlappingRows: boolean;
    readonly hitIds: readonly string[];
    readonly clickTargets: readonly string[];
    readonly keyboardFocusIds: readonly string[];
    readonly keyboardMovementNavigations: number;
    readonly keyboardTarget: string;
    readonly scrubCalls: readonly { readonly targetId: string; readonly behavior: string }[];
    readonly callsBeforeRelease: number;
    readonly callsAfterRelease: number;
  };
  readonly overflow: {
    readonly markerCount: number;
    readonly listClientHeight: number;
    readonly listScrollHeight: number;
    readonly listScrollTop: number;
    readonly rowHeight: number;
    readonly railHeight: number;
    readonly maximumHeight: number;
    readonly activeInsideList: boolean;
    readonly transcriptScrollTopBefore: number;
    readonly transcriptScrollTopAfter: number;
  };
  readonly reducedMotion: {
    readonly matches: boolean;
    readonly railAnimation: string;
    readonly markerTransition: string;
    readonly symbolTransition: string;
    readonly previewAnimation: string;
    readonly highlightDuration: number;
    readonly navigationBehavior: string;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runPromptNavigationHarness(): Promise<PromptNavigationHarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-prompt-navigation-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const stylesPath = join(harnessDir, "styles.css");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Transcript } from "./src/renderer/src/components/Transcript.tsx";

          const specialId = 'turn:"quoted"][data-probe=true]/🔥';
          const prompts = [
            { id: "prompt-one", label: "Inspect the renderer event path" },
            { id: "prompt-two", label: "Explain why the layout shifts" },
            { id: specialId, label: "Handle the special identifier safely" },
            { id: "prompt-four", label: "Compare the light and dark themes" },
            { id: "prompt-five", label: "Verify keyboard and pointer access" },
            { id: "prompt-six", label: "Summarize the completed behavior" },
          ];
          const answerFor = (index) => [
            "Response preview " + (index + 1) + " explains the observed behavior clearly.",
            "This deliberately long response gives the real transcript enough vertical content to scroll.",
            "It also exercises normal prose wrapping across several lines without using synthetic message markup.",
            "The navigation target should settle at the beginning of its prompt with a smooth transition.",
          ].join(" ").repeat(3);
          const itemsFor = (count) => Array.from({ length: count }, (_, index) =>
            prompts[index] ?? { id: "prompt-" + (index + 1), label: "Review message " + (index + 1) },
          ).flatMap((prompt, index) => [
            { kind: "user", id: prompt.id, text: prompt.label },
            { kind: "assistant", id: "answer-" + (index + 1), text: answerFor(index) },
          ]);

          window.agenc = new Proxy({}, {
            get: () => (...args) => Promise.resolve(args.length === 0 ? undefined : args[0]),
          });

          const scrollCalls = [];
          const animationCalls = [];
          Object.defineProperty(Element.prototype, "scrollIntoView", {
            configurable: true,
            value(options) {
              const target = this;
              const container = target.closest(".transcript");
              if (container instanceof HTMLElement) {
                const delta =
                  target.getBoundingClientRect().top -
                  container.getBoundingClientRect().top;
                container.scrollTop = Math.max(0, container.scrollTop + delta);
                container.dispatchEvent(new Event("scroll", { bubbles: false }));
              }
              scrollCalls.push({
                targetId: target instanceof HTMLElement ? target.dataset.itemId ?? "" : "",
                options,
                alignedDelta:
                  container instanceof HTMLElement
                    ? target.getBoundingClientRect().top - container.getBoundingClientRect().top
                    : Number.NaN,
              });
            },
          });

          const nativeAnimate = Element.prototype.animate;
          Object.defineProperty(Element.prototype, "animate", {
            configurable: true,
            value(keyframes, options) {
              const target = this;
              const prompt = target.closest(".msg-user-wrap[data-item-id]");
              animationCalls.push({
                targetId: prompt instanceof HTMLElement ? prompt.dataset.itemId ?? "" : "",
                keyframes: Array.isArray(keyframes) ? keyframes : [],
                options,
              });
              return nativeAnimate.call(target, keyframes, options);
            },
          });

          function Harness({ count = 6 }) {
            return React.createElement(
              "div",
              { id: "shell" },
              React.createElement(Transcript, {
                items: itemsFor(count),
                streaming: false,
                sessionKey: "prompt-navigation-harness",
                onRetry: () => false,
              }),
            );
          }

          const root = createRoot(document.getElementById("root"));
          const render = (count = 6) => flushSync(() =>
            root.render(React.createElement(Harness, { count })),
          );
          render();

          const wait = (milliseconds) =>
            new Promise((resolve) => window.setTimeout(resolve, milliseconds));
          const frame = () => new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          // Two frames are not the end of a 150 ms width transition. Reading
          // one mid-flight gives 9.21875px where the rule says 9px, which is
          // how main went red: seek the browser's own transitions to their end
          // rather than trusting a sleep to have outrun them.
          const settle = async () => {
            await frame();
            for (const animation of document.getAnimations()) {
              if (animation instanceof CSSTransition) {
                try { animation.finish(); } catch { /* an unfinishable animation is not this test's subject */ }
              }
            }
            await frame();
          };
          const markerFor = (id) =>
            Array.from(document.querySelectorAll(".prompt-navigation-marker")).find(
              (marker) => marker instanceof HTMLElement && marker.dataset.promptId === id,
            );
          const dimensions = () => {
            const transcript = document.querySelector(".transcript");
            const shell = document.getElementById("shell");
            return {
              transcriptClientWidth: transcript.clientWidth,
              transcriptScrollWidth: transcript.scrollWidth,
              shellClientWidth: shell.clientWidth,
              shellScrollWidth: shell.scrollWidth,
            };
          };

          const clearInteraction = () => {
            const marker = document.querySelector(".prompt-navigation-marker[data-focal='true']");
            marker?.dispatchEvent(new PointerEvent("pointerout", {
              bubbles: true, relatedTarget: document.body, pointerId: 1, pointerType: "mouse",
            }));
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          };
          const simpleCalls = () => scrollCalls.map((call) => ({
            targetId: call.targetId, behavior: call.options?.behavior ?? "",
          }));
          window.__PROMPT_NAVIGATION_HARNESS = {
            async resetKeyboard() {
              clearInteraction();
              scrollCalls.length = 0;
              markerFor("prompt-one").focus();
              await settle();
            },
            keyboardState() {
              return {
                focusId: document.activeElement?.dataset?.promptId ?? "",
                focusVisible: document.activeElement?.matches(":focus-visible") ?? false,
                outlineStyle: getComputedStyle(document.activeElement).outlineStyle,
                focusSymbolWidth: getComputedStyle(document.activeElement.querySelector(".prompt-navigation-marker-symbol")).width,
                focusColor: getComputedStyle(document.activeElement).color,
                focusBackground: getComputedStyle(document.activeElement).backgroundColor,
                calls: simpleCalls(),
                previewPosition: document.querySelector(".prompt-navigation-preview-position")?.getAttribute("aria-label") ?? "",
              };
            },
            async drag() {
              clearInteraction();
              const first = markerFor("prompt-one");
              const second = markerFor("prompt-two");
              const firstRect = first.getBoundingClientRect();
              const secondRect = second.getBoundingClientRect();
              const x = firstRect.left + firstRect.width / 2;
              const y = firstRect.top + firstRect.height / 2;
              const pointer = (type, targetY) => first.dispatchEvent(new PointerEvent(type, {
                bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse",
                isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
                clientX: x, clientY: targetY,
              }));
              scrollCalls.length = 0;
              pointer("pointerdown", y);
              pointer("pointermove", y + 3);
              const belowThresholdCalls = scrollCalls.length;
              pointer("pointerup", y + 3);
              first.click();
              const clickBehavior = scrollCalls.at(-1)?.options?.behavior ?? "";
              await settle();
              scrollCalls.length = 0;
              pointer("pointerdown", y);
              pointer("pointermove", y + 4);
              pointer("pointermove", y + 5);
              pointer("pointermove", secondRect.top + secondRect.height / 2);
              await settle();
              const calls = simpleCalls();
              const scrubbing = document.querySelector(".prompt-navigation-rail")?.dataset.scrubbing === "true";
              const previewVisible = document.querySelector(".prompt-navigation-preview") !== null;
              const callsBeforeRelease = scrollCalls.length;
              pointer("pointerup", secondRect.top + secondRect.height / 2);
              first.click();
              const callsAfterRelease = scrollCalls.length;
              await settle();
              return { belowThresholdCalls, clickBehavior, calls, scrubbing, previewVisible,
                callsBeforeRelease, callsAfterRelease };
            },
            async themeRest(theme) {
              document.documentElement.className = theme;
              clearInteraction();
              markerFor("prompt-two").click();
              await wait(180);
              await settle();
              const active = markerFor("prompt-two");
              const inactive = markerFor("prompt-four");
              const activeSymbolStyle = getComputedStyle(active.querySelector(".prompt-navigation-marker-symbol"));
              const lineStyle = getComputedStyle(active.querySelector("line"));
              return {
                theme,
                inactiveWidth: getComputedStyle(inactive.querySelector(".prompt-navigation-marker-symbol")).width,
                activeWidth: activeSymbolStyle.width,
                symbolHeight: activeSymbolStyle.height,
                symbolTransform: activeSymbolStyle.transform,
                symbolStrokeWidth: lineStyle.strokeWidth,
                symbolStrokeLinecap: lineStyle.strokeLinecap,
                markerColor: getComputedStyle(active).color,
              };
            },
            async themeFocal() {
              const marker = markerFor("prompt-two");
              marker.dispatchEvent(new PointerEvent("pointerover", {
                bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
              }));
              await wait(340);
              return {
                focalWidth: getComputedStyle(marker.querySelector(".prompt-navigation-marker-symbol")).width,
                focalSymbolOpacity: getComputedStyle(marker.querySelector(".prompt-navigation-marker-symbol")).opacity,
                focalBackground: getComputedStyle(marker).backgroundColor,
                focalDecoration: getComputedStyle(marker, "::before").content,
                numberCount: document.querySelectorAll(".prompt-navigation-marker-number").length,
                previewPosition: document.querySelector(".prompt-navigation-preview-position")?.getAttribute("aria-label") ?? "",
              };
            },
            async prepareDense() {
              clearInteraction();
              render(200);
              await wait(180);
              await settle();
              scrollCalls.length = 0;
            },
            markerPoint(id) {
              const rect = markerFor(id).getBoundingClientRect();
              // Native input uses integer CSS pixels; keep the pixel containing
              // the fractional center inside these deliberately narrow rows.
              return { x: Math.floor(rect.left + rect.width / 2), y: Math.floor(rect.top + rect.height / 2) };
            },
            denseGeometry() {
              const rail = document.querySelector(".prompt-navigation-rail");
              const railRect = rail.getBoundingClientRect();
              const shellRect = document.getElementById("shell").getBoundingClientRect();
              const list = document.querySelector(".prompt-navigation-list");
              const listRect = list.getBoundingClientRect();
              const markers = Array.from(document.querySelectorAll(".prompt-navigation-marker"));
              const rects = markers.map((marker) => marker.getBoundingClientRect());
              return {
                markerCount: markers.length,
                promptCountVariable: getComputedStyle(rail).getPropertyValue("--prompt-count").trim(),
                railWidth: railRect.width,
                railHeight: railRect.height,
                railLeft: railRect.left - shellRect.left,
                railCenterOffset: (railRect.top + railRect.bottom - shellRect.top - shellRect.bottom) / 2,
                maximumHeight: Math.min(innerHeight * 0.7, 640),
                rowHeight: rects[0].height,
                listClientHeight: list.clientHeight,
                listScrollHeight: list.scrollHeight,
                listScrollTop: list.scrollTop,
                firstInsideList: rects[0].top >= listRect.top + 8,
                lastInsideList: rects.at(-1).bottom <= listRect.bottom - 8 + 0.1,
                glyphsInsideRows: markers.every((marker, index) => {
                  const glyph = marker.querySelector("svg").getBoundingClientRect();
                  return glyph.height === 2 && glyph.top >= rects[index].top && glyph.bottom <= rects[index].bottom;
                }),
                nonOverlappingRows: rects.every((rect, index) => index === 0 || rect.top >= rects[index - 1].bottom),
                hitIds: markers.map((marker) => {
                  const point = this.markerPoint(marker.dataset.promptId);
                  return document.elementFromPoint(point.x, point.y)?.closest(".prompt-navigation-marker")?.dataset.promptId ?? "";
                }),
                roundedPixelMismatches: markers.flatMap((marker, index) => {
                  const rect = rects[index];
                  const x = rect.left + rect.width / 2;
                  const y = rect.top + rect.height / 2;
                  const roundedHit = document.elementFromPoint(Math.round(x), Math.round(y));
                  const roundedMarker = roundedHit?.closest(".prompt-navigation-marker");
                  if (roundedMarker === marker) return [];
                  return [{
                    id: marker.dataset.promptId, top: rect.top, bottom: rect.bottom, center: y,
                    roundedY: Math.round(y), roundedTag: roundedHit?.tagName,
                    roundedClass: roundedHit?.className, roundedId: roundedMarker?.dataset.promptId,
                    fractionalId: document.elementFromPoint(x, y)?.closest(".prompt-navigation-marker")?.dataset.promptId,
                  }];
                }),
              };
            },
            denseState() {
              return { calls: simpleCalls(), focusId: document.activeElement?.dataset?.promptId ?? "" };
            },
            async resetDenseKeyboard() {
              clearInteraction();
              markerFor("prompt-one").focus();
              scrollCalls.length = 0;
              await settle();
            },
            resetCalls() { scrollCalls.length = 0; },
            async overflow() {
              clearInteraction();
              render(400);
              await wait(120);
              markerFor("prompt-398").click();
              await settle();
              const transcript = document.querySelector(".transcript");
              const transcriptScrollTopBefore = transcript.scrollTop;
              await wait(800);
              const list = document.querySelector(".prompt-navigation-list");
              const activeRect = markerFor("prompt-398").getBoundingClientRect();
              const listRect = list.getBoundingClientRect();
              return {
                markerCount: document.querySelectorAll(".prompt-navigation-marker").length,
                listClientHeight: list.clientHeight,
                listScrollHeight: list.scrollHeight,
                listScrollTop: list.scrollTop,
                rowHeight: activeRect.height,
                railHeight: document.querySelector(".prompt-navigation-rail").getBoundingClientRect().height,
                maximumHeight: Math.min(innerHeight * 0.7, 640),
                activeInsideList: activeRect.top >= listRect.top && activeRect.bottom <= listRect.bottom,
                transcriptScrollTopBefore,
                transcriptScrollTopAfter: transcript.scrollTop,
              };
            },
            async reducedMotion() {
              render();
              await wait(80);
              await this.themeRest("theme-dark");
              await this.themeFocal();
              const marker = markerFor("prompt-two");
              return {
                matches: matchMedia("(prefers-reduced-motion: reduce)").matches,
                railAnimation: getComputedStyle(document.querySelector(".prompt-navigation-rail")).animationDuration,
                markerTransition: getComputedStyle(marker).transitionDuration,
                symbolTransition: getComputedStyle(marker.querySelector(".prompt-navigation-marker-symbol")).transitionDuration,
                previewAnimation: getComputedStyle(document.querySelector(".prompt-navigation-preview")).animationDuration,
                highlightDuration: animationCalls.at(-1)?.options?.duration,
                navigationBehavior: scrollCalls.at(-1)?.options?.behavior,
              };
            },
          };

          window.__PROMPT_NAVIGATION_RESULT = (async () => {
            await settle();
            await wait(80);

            const previewMarker = markerFor("prompt-two");
            previewMarker.dispatchEvent(new PointerEvent("pointerover", {
              bubbles: true,
              pointerId: 1,
              pointerType: "mouse",
              isPrimary: true,
            }));
            await wait(210);
            await settle();

            const preview = document.querySelector(".prompt-navigation-preview");
            const wideDimensions = dimensions();
            const wide = {
              railVisible: document.querySelector(".prompt-navigation-rail") !== null,
              promptCount: document.querySelectorAll(".msg-user-wrap[data-item-id]").length,
              markerCount: document.querySelectorAll(".prompt-navigation-marker").length,
              markerIds: Array.from(document.querySelectorAll(".prompt-navigation-marker"))
                .map((marker) => marker instanceof HTMLElement ? marker.dataset.promptId ?? "" : ""),
              previewTitle:
                preview?.querySelector(".prompt-navigation-preview-title")?.textContent ?? "",
              previewPosition:
                preview?.querySelector(".prompt-navigation-preview-position")?.getAttribute("aria-label") ?? "",
              previewBody:
                preview?.querySelector(".prompt-navigation-preview-body")?.textContent ?? "",
              previewVisible:
                preview instanceof HTMLElement && getComputedStyle(preview).display !== "none",
              ...wideDimensions,
            };

            const specialMarker = markerFor(specialId);
            specialMarker.click();
            await wait(180);
            await settle();

            const scrollCall = scrollCalls.at(-1);
            const animationCall = animationCalls.at(-1);
            const specialStyle = getComputedStyle(specialMarker);
            const navigation = {
              targetId: scrollCall?.targetId ?? "",
              behavior: scrollCall?.options?.behavior ?? null,
              block: scrollCall?.options?.block ?? null,
              inline: scrollCall?.options?.inline ?? null,
              alignedDelta: scrollCall?.alignedDelta ?? Number.NaN,
              animationTargetId: animationCall?.targetId ?? "",
              animationDuration:
                typeof animationCall?.options === "object"
                  ? animationCall.options.duration ?? null
                  : animationCall?.options ?? null,
              animationEasing:
                typeof animationCall?.options === "object"
                  ? animationCall.options.easing ?? null
                  : null,
              reducedMotion: window.matchMedia(
                "(prefers-reduced-motion: reduce)",
              ).matches,
              animationKeyframes: animationCall?.keyframes ?? [],
              active: specialMarker.dataset.active === "true",
              activeColor: specialStyle.color,
              symbolWidth: getComputedStyle(specialMarker.querySelector(".prompt-navigation-marker-symbol")).width,
            };

            document.getElementById("shell").style.width = "420px";
            await wait(100);
            await settle();
            const narrowDimensions = dimensions();
            const narrow = {
              railVisible: document.querySelector(".prompt-navigation-rail") !== null,
              ...narrowDimensions,
              documentClientWidth: document.documentElement.clientWidth,
              documentScrollWidth: document.documentElement.scrollWidth,
            };

            document.getElementById("shell").style.width = "1180px";
            await wait(100);
            await settle();

            return { wide, navigation, narrow };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "prompt-navigation-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      logLevel: "silent",
      // The timeline's ask cards reach the icon set (svg and png).
      loader: { ".svg": "dataurl", ".png": "dataurl" },
    });

    await copyFile(join(repoRoot, "src/renderer/styles.css"), stylesPath);
    await writeFile(
      htmlPath,
      [
        "<!doctype html><html class=\"theme-dark\"><head>",
        '<meta charset="utf-8"><link rel="stylesheet" href="styles.css">',
        '<style>body{margin:0}#shell{width:1180px;height:720px;display:flex;overflow:visible}</style>',
        '</head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
      ].join(""),
      "utf8",
    );
    await writeFile(
      mainPath,
      String.raw`
        const { app, BrowserWindow } = require("electron");
        app.setPath("userData", process.env.PROMPT_NAVIGATION_HARNESS_PROFILE);
        const { mkdir, writeFile } = require("node:fs/promises");
        const { join } = require("node:path");
        const htmlPath = process.env.PROMPT_NAVIGATION_HARNESS_HTML;
        app.commandLine.appendSwitch("disable-gpu");
        app.whenReady().then(async () => {
          const window = new BrowserWindow({
            show: false,
            width: 1280,
            height: 820,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
          });
          const devtools = window.webContents.debugger;
          try {
            await window.loadURL("about:blank");
            devtools.attach("1.3");
            await devtools.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
            await devtools.sendCommand("Emulation.setEmulatedMedia", {
              features: [
                { name: "prefers-reduced-motion", value: "no-preference" },
              ],
            });
            await window.loadFile(htmlPath);
            const result = await window.webContents.executeJavaScript(
              "window.__PROMPT_NAVIGATION_RESULT",
              true,
            );
            const evaluate = (code) => window.webContents.executeJavaScript(
              "(async () => { " + code + " })()", true,
            );
            const harness = "window.__PROMPT_NAVIGATION_HARNESS";
            const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
            const screenshotDir = process.env.PROMPT_NAVIGATION_SCREENSHOT_DIR;
            const capture = async (name) => {
              if (!screenshotDir) return;
              await mkdir(screenshotDir, { recursive: true });
              const image = await window.webContents.capturePage();
              if (image.isEmpty()) throw new Error("Empty offscreen screenshot: " + name);
              await writeFile(join(screenshotDir, name + ".png"), image.toPNG());
            };
            window.webContents.focus();
            await evaluate("await " + harness + ".resetKeyboard();");
            const focusIds = [];
            for (const keyCode of ["Down", "Right", "Up", "Left", "End", "Home", "Down"]) {
              window.webContents.sendInputEvent({ type: "keyDown", keyCode });
              window.webContents.sendInputEvent({ type: "keyUp", keyCode });
              await pause(25);
              const state = await evaluate("return " + harness + ".keyboardState();");
              focusIds.push(state.focusId);
            }
            const movement = await evaluate("return " + harness + ".keyboardState();");
            for (const keyCode of ["Enter", "Space"]) {
              window.webContents.sendInputEvent({ type: "keyDown", keyCode });
              window.webContents.sendInputEvent({
                type: "char", keyCode: keyCode === "Enter" ? "\r" : " ",
              });
              window.webContents.sendInputEvent({ type: "keyUp", keyCode });
              await pause(40);
            }
            await pause(240);
            const activated = await evaluate("return " + harness + ".keyboardState();");
            result.keyboard = {
              focusIds, movementNavigations: movement.calls.length,
              activations: activated.calls, focusVisible: activated.focusVisible,
              outlineStyle: activated.outlineStyle, focusSymbolWidth: activated.focusSymbolWidth,
              focusColor: activated.focusColor, focusBackground: activated.focusBackground,
              previewPosition: activated.previewPosition,
            };
            await capture("prompt-navigation-keyboard-focus");
            result.drag = await evaluate("return await " + harness + ".drag();");
            result.themes = [];
            for (const theme of ["", "theme-dark", "theme-glass", "theme-dark theme-glass"]) {
              const rest = await evaluate("return await " + harness + ".themeRest(" + JSON.stringify(theme) + ");");
              const name = theme.replaceAll(" ", "-") || "theme-light";
              await capture("prompt-navigation-" + name + "-rest");
              const focal = await evaluate("return await " + harness + ".themeFocal();");
              await capture("prompt-navigation-" + name + "-focal");
              result.themes.push({ ...rest, ...focal });
            }
            await evaluate("await " + harness + ".prepareDense();");
            const dense = await evaluate("return " + harness + ".denseGeometry();");
            await capture("prompt-navigation-200-messages-rest");
            const markerPoint = (id) => evaluate("return " + harness + ".markerPoint(" + JSON.stringify(id) + ");");
            for (const id of ["prompt-one", "prompt-100", "prompt-200"]) {
              const point = await markerPoint(id);
              window.webContents.sendInputEvent({ type: "mouseMove", ...point });
              window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
              window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
              await pause(35);
            }
            const denseClicked = await evaluate("return " + harness + ".denseState();");
            dense.clickTargets = denseClicked.calls.map((call) => call.targetId);
            await evaluate("await " + harness + ".resetDenseKeyboard();");
            dense.keyboardFocusIds = [];
            for (const keyCode of ["End", "Home", "End", "Up"]) {
              window.webContents.sendInputEvent({ type: "keyDown", keyCode });
              window.webContents.sendInputEvent({ type: "keyUp", keyCode });
              await pause(25);
              const state = await evaluate("return " + harness + ".denseState();");
              dense.keyboardFocusIds.push(state.focusId);
            }
            const denseMovement = await evaluate("return " + harness + ".denseState();");
            dense.keyboardMovementNavigations = denseMovement.calls.length;
            window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
            window.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
            window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
            await pause(35);
            const denseActivated = await evaluate("return " + harness + ".denseState();");
            dense.keyboardTarget = denseActivated.calls.at(-1)?.targetId ?? "";
            await pause(180);
            await capture("prompt-navigation-200-messages-focus");
            await evaluate(harness + ".resetCalls();");
            const firstPoint = await markerPoint("prompt-one");
            window.webContents.sendInputEvent({ type: "mouseMove", ...firstPoint });
            window.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...firstPoint });
            // One scrub per marker, waited for rather than slept through: a
            // fixed pause left the whole margin to the runner, and on a loaded
            // one the two moves coalesced into a single call, which the
            // assertion could not tell from a scrub that never happened (#200).
            let expected = 0;
            for (const id of ["prompt-100", "prompt-200"]) {
              const point = await markerPoint(id);
              expected += 1;
              window.webContents.sendInputEvent({ type: "mouseMove", ...point });
              let seen = 0;
              for (let attempt = 0; attempt < 60; attempt += 1) {
                seen = (await evaluate("return " + harness + ".denseState();")).calls.length;
                if (seen >= expected) break;
                await pause(25);
              }
              if (seen < expected) {
                throw new Error("scrub to " + id + " never reached the rail: " + seen + " of " + expected + " calls after 1.5 s");
              }
            }
            const denseScrubbed = await evaluate("return " + harness + ".denseState();");
            dense.scrubCalls = denseScrubbed.calls;
            dense.callsBeforeRelease = denseScrubbed.calls.length;
            const lastPoint = await markerPoint("prompt-200");
            window.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...lastPoint });
            await pause(35);
            const denseReleased = await evaluate("return " + harness + ".denseState();");
            dense.callsAfterRelease = denseReleased.calls.length;
            dense.listScrollTop = (await evaluate("return " + harness + ".denseGeometry();")).listScrollTop;
            result.dense = dense;
            result.overflow = await evaluate("return await " + harness + ".overflow();");
            await capture("prompt-navigation-long-history");
            await devtools.sendCommand("Emulation.setEmulatedMedia", {
              features: [{ name: "prefers-reduced-motion", value: "reduce" }],
            });
            result.reducedMotion = await evaluate("return await " + harness + ".reducedMotion();");
            if (screenshotDir) {
              await writeFile(join(screenshotDir, "prompt-navigation-measurements.json"), JSON.stringify(result, null, 2));
            }
            process.stdout.write("PROMPT_NAVIGATION_RESULT:" + JSON.stringify(result) + "\n");
            if (devtools.isAttached()) devtools.detach();
            app.quit();
          } catch (error) {
            if (devtools.isAttached()) devtools.detach();
            process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
            app.exit(1);
          }
        });
      `,
      "utf8",
    );

    const output = await new Promise<{ stdout: string; stderr: string }>((resolveOutput, reject) => {
      const child = spawn(
        electronPath,
        [
          "--headless",
          "--no-sandbox",
          "--disable-gpu",
          // Prove the CDP override wins even when the CI host starts reduced.
          "--force-prefers-reduced-motion",
          `--user-data-dir=${profilePath}`,
          mainPath,
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
            PROMPT_NAVIGATION_HARNESS_HTML: htmlPath,
            PROMPT_NAVIGATION_HARNESS_PROFILE: profilePath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Electron prompt-navigation harness timed out.\n${stderr}`));
      }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          reject(new Error(`Electron prompt-navigation harness exited with ${String(code)}.\n${stderr}`));
          return;
        }
        resolveOutput({ stdout, stderr });
      });
    });

    const marker = "PROMPT_NAVIGATION_RESULT:";
    const resultLine = output.stdout.split("\n").find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(
        `Electron prompt-navigation harness returned no result.\n${output.stdout}\n${output.stderr}`,
      );
    }
    return JSON.parse(resultLine.slice(marker.length)) as PromptNavigationHarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("Prompt navigation rail rendered behavior", () => {
  it("preserves navigation, keyboard access, scrubbing, overflow and neutral themes in Electron", async () => {
    const result = await runPromptNavigationHarness();
    const specialId = 'turn:"quoted"][data-probe=true]/🔥';

    expect(result.wide.railVisible).toBe(true);
    expect(result.wide.promptCount).toBe(6);
    expect(result.wide.markerCount).toBe(result.wide.promptCount);
    expect(result.wide.markerIds).toHaveLength(new Set(result.wide.markerIds).size);
    expect(result.wide.markerIds).toContain(specialId);
    expect(result.wide.previewVisible).toBe(true);
    expect(result.wide.previewTitle).toBe("Explain why the layout shifts");
    expect(result.wide.previewPosition).toBe("message 2 of 6");
    expect(result.wide.previewBody).toContain("Response preview 2");
    expect(result.wide.transcriptScrollWidth).toBe(result.wide.transcriptClientWidth);
    expect(result.wide.shellScrollWidth).toBe(result.wide.shellClientWidth);

    expect(result.navigation.targetId).toBe(specialId);
    expect(result.navigation.behavior).toBe("smooth");
    expect(result.navigation.block).toBe("start");
    expect(result.navigation.inline).toBe("nearest");
    expect(Math.abs(result.navigation.alignedDelta)).toBeLessThanOrEqual(1);
    expect(result.navigation.animationTargetId).toBe(specialId);
    expect(result.navigation.reducedMotion).toBe(false);
    expect(result.navigation.animationDuration).toBe(1400);
    expect(result.navigation.animationEasing).toBe("cubic-bezier(0.23, 1, 0.32, 1)");
    expect(result.navigation.animationKeyframes).toMatchObject([
      { offset: 0 },
      { offset: 0.35 },
      { offset: 1 },
    ]);
    expect(result.navigation.active).toBe(true);
    expect(result.navigation.activeColor).toBe("rgb(237, 237, 240)");
    expect(result.navigation.symbolWidth).toBe("9px");

    expect(result.narrow.railVisible).toBe(false);
    expect(result.narrow.transcriptScrollWidth).toBe(result.narrow.transcriptClientWidth);
    expect(result.narrow.shellScrollWidth).toBe(result.narrow.shellClientWidth);
    expect(result.narrow.documentScrollWidth).toBe(result.narrow.documentClientWidth);

    expect(result.keyboard.focusIds).toEqual([
      "prompt-two", specialId, "prompt-two", "prompt-one", "prompt-six", "prompt-one", "prompt-two",
    ]);
    expect(result.keyboard.movementNavigations).toBe(0);
    expect(result.keyboard.activations).toEqual([
      { targetId: "prompt-two", behavior: "smooth" },
      { targetId: "prompt-two", behavior: "smooth" },
    ]);
    expect(result.keyboard.focusVisible).toBe(true);
    expect(result.keyboard.outlineStyle).toBe("none");
    expect(result.keyboard.focusSymbolWidth).toBe("12px");
    expect(result.keyboard.focusColor).toBe("rgb(237, 237, 240)");
    expect(result.keyboard.focusBackground).toBe("rgba(0, 0, 0, 0)");
    expect(result.keyboard.previewPosition).toBe("message 2 of 6");

    expect(result.drag.belowThresholdCalls).toBe(0);
    expect(result.drag.clickBehavior).toBe("smooth");
    expect(result.drag.calls).toEqual([
      { targetId: "prompt-one", behavior: "auto" },
      { targetId: "prompt-two", behavior: "auto" },
    ]);
    expect(result.drag.scrubbing).toBe(true);
    expect(result.drag.previewVisible).toBe(false);
    expect(result.drag.callsBeforeRelease).toBe(2);
    expect(result.drag.callsAfterRelease).toBe(result.drag.callsBeforeRelease);

    expect(result.themes).toHaveLength(4);
    for (const theme of result.themes) {
      expect(theme.inactiveWidth).toBe("6px");
      expect(theme.activeWidth).toBe("9px");
      expect(theme.symbolHeight).toBe("2px");
      expect(theme.symbolTransform).toBe("none");
      expect(theme.symbolStrokeWidth).toBe("1.5px");
      expect(theme.symbolStrokeLinecap).toBe("round");
      const colorChannels = theme.markerColor.match(/\d+/g)?.map(Number) ?? [];
      expect(colorChannels).toHaveLength(3);
      expect(Math.max(...colorChannels) - Math.min(...colorChannels)).toBeLessThan(16);
      expect(theme.focalWidth).toBe("12px");
      expect(theme.focalSymbolOpacity).toBe("1");
      expect(theme.focalBackground).toBe("rgba(0, 0, 0, 0)");
      expect(theme.focalDecoration).toBe("none");
      expect(theme.numberCount).toBe(0);
      expect(theme.previewPosition).toBe("message 2 of 6");
    }

    expect(result.dense.markerCount).toBe(200);
    expect(result.dense.promptCountVariable).toBe("200");
    expect(result.dense.railWidth).toBe(24);
    expect(result.dense.railLeft).toBe(16);
    expect(Math.abs(result.dense.railCenterOffset)).toBeLessThanOrEqual(0.1);
    expect(result.dense.railHeight).toBeLessThanOrEqual(result.dense.maximumHeight + 0.1);
    expect(result.dense.rowHeight).toBeGreaterThanOrEqual(2);
    expect(result.dense.rowHeight).toBeLessThan(3);
    expect(result.dense.listScrollHeight).toBe(result.dense.listClientHeight);
    expect(result.dense.listScrollTop).toBe(0);
    expect(result.dense.firstInsideList).toBe(true);
    expect(result.dense.lastInsideList).toBe(true);
    expect(result.dense.glyphsInsideRows).toBe(true);
    expect(result.dense.nonOverlappingRows).toBe(true);
    expect(result.dense.hitIds).toHaveLength(200);
    expect(new Set(result.dense.hitIds).size).toBe(200);
    expect(result.dense.hitIds[0]).toBe("prompt-one");
    expect(result.dense.hitIds[199]).toBe("prompt-200");
    expect(result.dense.hitIds).not.toContain("");
    expect(result.dense.clickTargets).toEqual(["prompt-one", "prompt-100", "prompt-200"]);
    expect(result.dense.keyboardFocusIds).toEqual(["prompt-200", "prompt-one", "prompt-200", "prompt-199"]);
    expect(result.dense.keyboardMovementNavigations).toBe(0);
    expect(result.dense.keyboardTarget).toBe("prompt-199");
    expect(result.dense.scrubCalls).toEqual([
      { targetId: "prompt-100", behavior: "auto" },
      { targetId: "prompt-200", behavior: "auto" },
    ]);
    expect(result.dense.callsBeforeRelease).toBe(2);
    expect(result.dense.callsAfterRelease).toBe(result.dense.callsBeforeRelease);

    expect(result.overflow.markerCount).toBe(400);
    expect(result.overflow.rowHeight).toBe(2);
    expect(result.overflow.railHeight).toBeLessThanOrEqual(result.overflow.maximumHeight + 0.1);
    expect(result.overflow.listScrollHeight).toBeGreaterThan(result.overflow.listClientHeight);
    expect(result.overflow.listScrollTop).toBeGreaterThan(0);
    expect(result.overflow.activeInsideList).toBe(true);
    expect(result.overflow.transcriptScrollTopAfter).toBe(result.overflow.transcriptScrollTopBefore);

    expect(result.reducedMotion.matches).toBe(true);
    // The app-wide reduced-motion rule preserves animation events at 0.01ms.
    for (const duration of [
      result.reducedMotion.railAnimation,
      result.reducedMotion.previewAnimation,
      result.reducedMotion.markerTransition,
      result.reducedMotion.symbolTransition,
    ]) {
      expect(Number.parseFloat(duration)).toBeLessThanOrEqual(0.00001);
    }
    expect(result.reducedMotion.highlightDuration).toBe(0);
    expect(result.reducedMotion.navigationBehavior).toBe("auto");
  }, 30_000);
});
