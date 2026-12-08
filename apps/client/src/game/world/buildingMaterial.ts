/**
 * 夜のビルの見た目（シェーダー）。
 * 窓の画像は使わず、壁の「横の位置」と「高さ」から窓の格子を計算し、ランダムに明かりを点ける。
 * 遠くでは窓が細かくなりすぎてチラつくので、平均の色に溶かす。
 */
import * as THREE from 'three'

const vertexShader = /* glsl */ `
  attribute float seed;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vSeed;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vNormal = normal;
    vSeed = seed;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 moonDir;
  uniform float litRatio;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying float vSeed;
  #include <fog_pars_fragment>

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  void main() {
    vec3 n = normalize(vNormal);
    float tone = 0.22 + 0.22 * hash(vec3(vSeed * 91.0, 1.0, 2.0));
    vec3 base = vec3(tone) * mix(vec3(1.0), vec3(1.08, 1.0, 0.9), hash(vec3(vSeed * 17.0, 3.0, 1.0)));
    float light = max(dot(n, moonDir), 0.0) * 0.35 + 0.16 + 0.1 * n.y;
    vec3 wall = base * light;
    vec3 col = wall;

    if (n.y < 0.5) {
      // 窓の格子（1フロア 3.6m、窓の間隔 2.4m）
      vec2 cell = vec2(vUv.x / 2.4, vUv.y / 3.6);
      vec2 id = floor(cell);
      vec2 f = fract(cell);
      float inWin = step(0.16, f.x) * step(f.x, 0.84) * step(0.24, f.y) * step(f.y, 0.80);
      float density = litRatio * mix(0.45, 1.3, hash(vec3(vSeed * 7.0, 5.0, 9.0)));
      float lit = step(1.0 - density, hash(vec3(id, vSeed * 113.0)));
      vec3 warm = vec3(1.0, 0.76, 0.45);
      vec3 cool = vec3(0.72, 0.86, 1.0);
      vec3 wc = mix(warm, cool, step(0.62, hash(vec3(id.y, vSeed * 31.0, 7.0))));
      wc *= 0.45 + 0.75 * hash(vec3(id, 3.0));
      vec3 glass = vec3(0.02, 0.025, 0.04) + base * 0.08;
      vec3 win = mix(glass, wc, lit);

      // 1階は店舗（明るい大きな窓）
      if (vUv.y < 4.2) {
        float shop = step(0.45, hash(vec3(floor(vUv.x / 6.0), vSeed * 5.0, 1.0)));
        float shopWin = step(0.6, vUv.y) * step(vUv.y, 3.4) * step(0.08, fract(vUv.x / 6.0));
        win = mix(glass, vec3(1.0, 0.86, 0.66) * 1.1, shop);
        inWin = shopWin;
      }

      vec3 pattern = mix(wall, win, inWin);
      // 遠くは平均の色に（チラつき防止）
      vec2 fw = fwidth(cell);
      float fade = clamp(1.6 - max(fw.x, fw.y) * 2.5, 0.0, 1.0);
      vec3 avg = wall * 0.6 + mix(glass, wc, density) * 0.28;
      col = mix(avg, pattern, fade);
    } else {
      col = base * 0.55 * light;
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`

export function createBuildingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        moonDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
        litRatio: { value: 0.32 },
      },
    ]),
    vertexShader,
    fragmentShader,
    fog: true,
  })
}
