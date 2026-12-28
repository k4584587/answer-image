// In the mod runtime, but not yet in TypeScript's lib (5.9)
declare global {
  interface Uint8ArrayConstructor { fromBase64(base64: string): Uint8Array }
}
export {}
