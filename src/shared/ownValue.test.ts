import { expect, it } from "vitest";
import { ownValue } from "./ownValue.js";

it("reads only own keys on plain, cloned, and null-prototype dictionaries", () => {
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype"]) {
    for (const empty of [{}, Object.create(null), undefined]) expect(ownValue(empty, name)).toBeUndefined();
    expect(ownValue(Object.create({ [name]: "inherited" }), name)).toBeUndefined();
    const own = { [name]: "own" };
    expect(ownValue(own, name)).toBe("own");
    expect(ownValue(structuredClone(own), name)).toBe("own");
  }
});
