"use strict";

const { existsSync } = require("node:fs");
const { join } = require("node:path");

/**
 * The public source export (scripts/release/export-public-source.mjs) writes this file at its root. It has no
 * Admin edition, so the Admin edition check is skipped there and only there. The private repository never has
 * the file, so its build must find the check and the strings it reads, and fails when either is missing.
 */
const PUBLIC_SOURCE_MARKER = ".public-source";

function isPublicSource(root) {
  return existsSync(join(root, PUBLIC_SOURCE_MARKER));
}

module.exports = { PUBLIC_SOURCE_MARKER, isPublicSource };
