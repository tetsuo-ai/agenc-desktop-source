/// <reference types="vite/client" />

import type { RendererApi } from "./rendererApi.js";

declare global {
  interface Window {
    readonly agenc: RendererApi;
  }
}

export {};
