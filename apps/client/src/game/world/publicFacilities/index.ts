/**
 * 公共施設モジュール（R4 Muse52）。
 * 分類は shared、ファサードは facade.glsl.ts を buildingMaterial.ts が差し込む。
 */
export * from './types.ts'
export * from './classification.ts'
export * from './lighting.ts'
export * from './materials.ts'
export * from './textures.ts'
export * from './props.ts'
export { PUBLIC_FACADE_GLSL } from './facade.glsl.ts'
