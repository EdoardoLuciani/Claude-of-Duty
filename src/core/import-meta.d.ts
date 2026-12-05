// Bun bundler extensions; absent in raw source imports.
interface ImportMeta {
  readonly PRODUCTION?: boolean;
  /** Fixed at build/dev-server startup; absent when imported without the build plugin. */
  readonly BUILD_REVISION?: string;
  /** Its HMR client awaits a returned promise before replacing modules. */
  readonly hot?: { dispose(callback: (data: unknown) => void | Promise<void>): void };
}
