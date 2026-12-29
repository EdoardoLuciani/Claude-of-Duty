// Bun bundler extension; raw source imports do not see it.
interface ImportMeta {
  /** Fixed at build/dev-server startup; absent when imported without the build plugin. */
  readonly BUILD_REVISION?: string;
}
