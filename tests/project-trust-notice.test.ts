import { expect, it } from "vitest";
import { projectTrustNotice } from "../src/renderer/src/projectTrustNotice.js";

it("names the project in plain words, home-relative", () => {
  expect(projectTrustNotice("/Users/sam/repo", "/Users/sam")).toBe(
    "This folder is part of the project at ~/repo. Trusting it trusts that project.",
  );
  expect(projectTrustNotice("/Users/sam/repo", "/Users/sam/")).toContain("at ~/repo.");
  expect(projectTrustNotice("C:\\Users\\sam\\repo", "C:\\Users\\sam")).toContain("at ~\\repo.");
});

it("keeps the full path outside home or when home is unknown", () => {
  expect(projectTrustNotice("/srv/repo", "/Users/sam")).toContain("at /srv/repo.");
  expect(projectTrustNotice("/Users/samantha/repo", "/Users/sam")).toContain("at /Users/samantha/repo.");
  expect(projectTrustNotice("/Users/sam/repo", undefined)).toContain("at /Users/sam/repo.");
  expect(projectTrustNotice("/Users/sam/repo", "")).toContain("at /Users/sam/repo.");
});

it("uses no em dash", () => {
  expect(projectTrustNotice("/Users/sam/repo", "/Users/sam")).not.toMatch(/\u2014/);
});
