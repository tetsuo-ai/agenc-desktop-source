/**
 * A web reference the agent hands over must become a card the user can
 * click — never "open index.html yourself". Relative page names resolve
 * against the session's working directory; dev-server addresses count as
 * real hosts.
 */
import { describe, expect, it } from "vitest";

import { linkTargetsFrom } from "../src/renderer/src/components/Transcript.js";

describe("linkTargetsFrom", () => {
  it("resolves a bare page name against the working directory", () => {
    expect(
      linkTargetsFrom("Un solo archivo, sin build. Abre `index.html` en el navegador.", "/repo/landing"),
    ).toEqual(["/repo/landing/index.html"]);
  });

  it("resolves nested and ./-prefixed names once each", () => {
    expect(
      linkTargetsFrom("La página está en ./dist/site.html (dist/site.html).", "/w"),
    ).toEqual(["/w/dist/site.html"]);
  });

  it("does not double up when the absolute path is already cited", () => {
    expect(
      linkTargetsFrom("Escribí /repo/landing/index.html — abre index.html.", "/repo/landing"),
    ).toEqual(["/repo/landing/index.html"]);
  });

  it("leaves relative names alone without a working directory", () => {
    expect(linkTargetsFrom("Abre index.html en el navegador.")).toEqual([]);
  });

  it("keeps dev-server addresses even without a dotted host", () => {
    expect(
      linkTargetsFrom("Sirviendo en http://localhost:5173 ahora."),
    ).toEqual(["http://localhost:5173"]);
  });

  it("still refuses prose about bare schemes", () => {
    expect(linkTargetsFrom("usa URLs `https://` reales")).toEqual([]);
  });
});

import { modePrefix, stripModePrefixes } from "../src/renderer/src/components/composerModes.js";
import { isLeakedPrefixTitle } from "../src/renderer/src/sessionMeta.js";

describe("stripModePrefixes", () => {
  it("strips every armed prefix, whatever the order", () => {
    const content = `${modePrefix(["plan", "swarm"])}busca la historia de cuba`;
    expect(stripModePrefixes(content)).toBe("busca la historia de cuba");
    const swapped = `${modePrefix(["swarm", "plan"])}busca la historia de cuba`;
    expect(stripModePrefixes(swapped)).toBe("busca la historia de cuba");
  });

  it("flags titles that are only a leaked prefix slice", () => {
    expect(isLeakedPrefixTitle("Plan mode is on. If this needs real work, use…")).toBe(true);
    expect(isLeakedPrefixTitle("busca la historia de cuba")).toBe(false);
  });
});

it("keeps the drive and filename for Windows page cards", async () => {
  const { linkLabel } = await import("../src/renderer/src/components/LinkCard.js");
  const file = "C:\\Jörg A\\site\\home.html";
  expect(linkTargetsFrom("[Open](" + file + ")", "C:\\Jörg A")).toEqual([file]);
  expect(linkTargetsFrom("See D:/site/test.html")).toEqual(["D:/site/test.html"]);
  expect(linkTargetsFrom("See D:\\site\\test.html")).toEqual(["D:\\site\\test.html"]);
  expect(linkLabel(file)).toBe("home.html");
  expect(linkTargetsFrom("See file:///C:/J%C3%B6rg%20A/view.html", "C:\\Jörg A")).toEqual(["C:/Jörg A/view.html"]);
});
