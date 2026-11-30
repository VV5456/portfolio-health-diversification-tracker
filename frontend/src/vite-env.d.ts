/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional absolute API base URL; defaults to "/api" (same origin). */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
