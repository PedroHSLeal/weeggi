// `import path from "x.wasm" with { type: "file" }`: Bun gives the file's
// path (embedded by `bun build --compile`).
declare module "*.wasm" {
  const path: string;
  export default path;
}
