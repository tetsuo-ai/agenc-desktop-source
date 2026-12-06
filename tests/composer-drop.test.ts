import { describe, expect, it } from "vitest";

import {
  DROPPED_IMAGE_URL_LIMIT,
  planDroppedTransfer,
  transferCarriesAttachable,
} from "../src/renderer/src/composerDrop.js";

function transfer(input: {
  readonly files?: readonly { readonly name: string; readonly type: string }[];
  readonly types?: readonly string[];
  readonly data?: Readonly<Record<string, string>>;
}) {
  return {
    files: (input.files ?? []) as unknown as ArrayLike<File>,
    types: input.types ?? [],
    getData: (type: string) => input.data?.[type] ?? "",
  };
}

describe("planDroppedTransfer", () => {
  it("attaches dropped files and ignores any URLs riding along", () => {
    const plan = planDroppedTransfer(
      transfer({
        files: [{ name: "shapes.png", type: "image/png" }],
        data: { "text/uri-list": "https://example.test/shapes.png" },
      }),
    );
    expect(plan.files).toHaveLength(1);
    expect(plan.imageUrls).toEqual([]);
  });

  it("keeps the image URLs of a page drag that carries no file", () => {
    const plan = planDroppedTransfer(
      transfer({
        types: ["text/uri-list", "text/html"],
        data: {
          "text/uri-list": "# a comment\nhttps://example.test/a.png\r\nhttps://example.test/a.png\n",
          "text/plain": "https://example.test/a.png",
        },
      }),
    );
    expect(plan.files).toEqual([]);
    expect(plan.imageUrls).toEqual(["https://example.test/a.png"]);
  });

  it("takes a data:image URL and refuses other schemes and plain text", () => {
    const data = "data:image/png;base64,iVBORw0KGgo=";
    expect(planDroppedTransfer(transfer({ data: { "text/plain": data } })).imageUrls).toEqual([data]);
    for (const text of ["file:///tmp/x.png", "ftp://host/x.png", "hello there", "javascript:alert(1)"]) {
      expect(planDroppedTransfer(transfer({ data: { "text/plain": text } })).imageUrls, text).toEqual([]);
    }
  });

  it("caps the URL list and survives a transfer without getData", () => {
    const many = Array.from({ length: 12 }, (_, i) => `https://example.test/${i}.png`).join("\n");
    expect(
      planDroppedTransfer(transfer({ data: { "text/uri-list": many } })).imageUrls,
    ).toHaveLength(DROPPED_IMAGE_URL_LIMIT);
    expect(planDroppedTransfer({ files: [] })).toEqual({ files: [], imageUrls: [] });
    expect(planDroppedTransfer(null)).toEqual({ files: [], imageUrls: [] });
  });
});

describe("transferCarriesAttachable", () => {
  it("welcomes files and URL drags during dragover, nothing else", () => {
    expect(transferCarriesAttachable(transfer({ types: ["Files"] }))).toBe(true);
    expect(transferCarriesAttachable(transfer({ types: ["text/uri-list", "text/html"] }))).toBe(true);
    expect(transferCarriesAttachable(transfer({ types: ["text/plain"] }))).toBe(false);
    expect(transferCarriesAttachable(null)).toBe(false);
  });
});
