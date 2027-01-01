// Bun bundler extension; raw source imports do not see it.
interface ImportMeta {
  /** Set by `build/bun.ts build`; the dev server answers `/revision` instead. */
  readonly BUILD_REVISION?: string;
}
