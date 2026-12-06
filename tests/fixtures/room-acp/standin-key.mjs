import { randomBytes } from "node:crypto";

// Keep the positive control distinct from the sample reply, including its decoded usage numbers.
export const standinKey = () => Array.from(randomBytes(128), byte => byte & 1 ? "~Q" : "~Z").join("");
