import type { Engine, Model } from '../reader'

export const env: {
  wasm: { wasmPaths: { mjs: string }; wasmBinary: ArrayBuffer; numThreads: number }
}
export const InferenceSession: { create(model: ArrayBuffer): Promise<Model> }
export const Tensor: Engine['Tensor']
