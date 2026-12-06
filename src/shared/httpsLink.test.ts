import { expect, it } from "vitest";
import { httpsLink } from "./httpsLink.js";

it("allows only absolute HTTPS links for shell popups and plugin metadata", () => {
  expect(httpsLink("HTTPS://EXAMPLE.test/a?b")).toBe("https://example.test/a?b");
  for (const target of [undefined, "/path", "http://example.test", "file:///tmp/x", "mailto:a@example.test",
    "example-app://open", "data:text/plain,abc", "javascript:void(0)"]) {
    expect(httpsLink(target)).toBeUndefined();
  }
});
