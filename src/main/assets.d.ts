/**
 * electron-vite copies `?asset` imports next to the bundle and rewrites
 * them to a runtime path, so they resolve in dev and inside the package.
 */
declare module "*?asset" {
  const path: string;
  export default path;
}

declare module "*.mjs?raw" {
  const source: string;
  export default source;
}
