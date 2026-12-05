declare module '*.wasm' {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}

declare module '*.wasm.mjs' {
  const base64: string;
  export default base64;
}
