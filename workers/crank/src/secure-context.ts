// Shared helpers: @solana/kit's browser build refuses WebCrypto unless globalThis.isSecureContext
// is true, and workerd doesn't define it. Workers only run behind Cloudflare's TLS, and WebCrypto
// Ed25519 is fully supported, so declare it. Imported first by src/index.ts.
if (!(globalThis as { isSecureContext?: boolean }).isSecureContext) {
  Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true });
}
export {};
