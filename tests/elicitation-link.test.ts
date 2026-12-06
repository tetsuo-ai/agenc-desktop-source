import { describe, expect, it } from "vitest";

import { elicitationLinkOf, spellOutHidden } from "../src/renderer/src/components/elicitationLink.js";

describe("the link an MCP server asks the user to open", () => {
  it("parses an ordinary link into its host, origin and serialized form", () => {
    expect(elicitationLinkOf("https://github.com/login/device?code=AB12")).toEqual({
      valid: true,
      href: "https://github.com/login/device?code=AB12",
      origin: "https://github.com",
      host: "github.com",
      credentials: false,
    });
  });

  it("shows the host a user name hides, and says the link carries one", () => {
    expect(elicitationLinkOf("https://trusted.example@evil.example/login")).toMatchObject({
      valid: true,
      host: "evil.example",
      origin: "https://evil.example",
      credentials: true,
    });
  });

  it("shows lookalike and invisible characters in a host as the host really is", () => {
    // Cyrillic a, not Latin a.
    expect(elicitationLinkOf("https://\u0430pple.com/login")).toMatchObject({ valid: true, host: "xn--pple-43d.com" });
    // A zero-width space vanishes from the host the browser would open.
    expect(elicitationLinkOf("https://exa\u200bmple.com/")).toMatchObject({ valid: true, host: "example.com" });
  });

  it("never passes a direction control through to the screen", () => {
    const inPath = elicitationLinkOf("https://example.com/download/\u202egnp.exe");
    expect(inPath).toMatchObject({ valid: true, host: "example.com" });
    expect(inPath.valid && inPath.href).toBe("https://example.com/download/%E2%80%AEgnp.exe");
    // In the host it makes the link invalid, and the note spells it out.
    expect(elicitationLinkOf("https://trusted.example\u202e.evil.example/")).toEqual({
      valid: false,
      shown: "https://trusted.example<U+202E>.evil.example/",
    });
  });

  it("refuses anything that is not a web link", () => {
    for (const raw of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "not a link", ""]) {
      expect(elicitationLinkOf(raw).valid, raw).toBe(false);
    }
    expect(elicitationLinkOf(undefined)).toEqual({ valid: false, shown: "" });
  });

  it("keeps a very long link whole", () => {
    const long = "https://example.com/" + "a".repeat(20_000);
    const link = elicitationLinkOf(long);
    expect(link).toMatchObject({ valid: true, host: "example.com" });
    expect(link.valid && link.href.length).toBe(long.length);
  });

  it("spells out invisible and direction characters", () => {
    expect(spellOutHidden("a\u200fb\u2066c\u0000d")).toBe("a<U+200F>b<U+2066>c<U+0000>d");
    expect(spellOutHidden("plain")).toBe("plain");
  });
});
