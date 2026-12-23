/**
 * 航空障害灯のマテリアル（建物・都市景観担当 Muse②、2026-12-24）。
 *
 * 従来は全棟が同じ位相で一斉に赤く点滅していた（Buildings.tick の
 * 0.8秒切替）。実際の夜景では棟ごとに位相がずれ、高さで灯の種類も違う:
 *   150m以上 … 白色閃光（短い閃光）
 *   90〜150m … 赤色の二重点滅
 *   60〜90m  … 赤色のゆっくりした明滅
 * 位相はインスタンスのワールド位置から決める（cityDistrict.beaconPhase と
 * 同じ考え方）ので、タイルを読み直しても同じ棟は同じ位相で点滅する。
 * 描画は従来どおりタイルごとの InstancedMesh 1つで、個別 Mesh や
 * ライトは増やさない。遠くでも見失わないよう、距離に応じて見かけの
 * 大きさの下限を保つ（近づいたときに巨大化しないよう上限も付ける）。
 * 昼は弱く、夜に強く光る（setBeaconNight で windowGlow 相当を渡す）。
 */
import * as THREE from 'three'

export interface CityBeaconMaterial {
  material: THREE.MeshBasicMaterial
  /** 時刻（秒）と夜の度合い（0=昼、1=夜）を更新する */
  update(timeSec: number, night: number): void
  dispose(): void
}

export function createCityBeaconMaterial(): CityBeaconMaterial {
  const uniforms = {
    uBeaconTime: { value: 0 },
    uBeaconNight: { value: 1 },
  }
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uBeaconTime;
         uniform float uBeaconNight;
         varying vec3 vBeaconColor;
         float beaconHash(vec2 p) {
           vec3 p3 = fract(vec3(p.xyx) * 0.1031);
           p3 += dot(p3, p3.yzx + 33.33);
           return fract((p3.x + p3.y) * p3.z);
         }`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           vec3 beaconPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
         #else
           vec3 beaconPos = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
         #endif
         float beaconH = beaconPos.y;
         float beaconPhase = beaconHash(floor(beaconPos.xz * 0.1));
         float beaconI = 0.05;
         vec3 beaconCol = vec3(3.0, 0.16, 0.1);
         if (beaconH >= 150.0) {
           // 白色閃光: 短い閃光＋弱い残光（周期1.6秒）
           float bt = fract(uBeaconTime / 1.6 + beaconPhase);
           float flash = exp(-pow((bt - 0.08) / 0.035, 2.0));
           beaconI = min(1.0, flash + 0.04);
           beaconCol = vec3(3.2, 3.1, 2.9);
         } else if (beaconH >= 90.0) {
           // 赤色の二重点滅（周期2.4秒）
           float bt = fract(uBeaconTime / 2.4 + beaconPhase);
           float p1 = exp(-pow((bt - 0.1) / 0.055, 2.0));
           float p2 = exp(-pow((bt - 0.32) / 0.055, 2.0));
           beaconI = min(1.0, max(p1, p2) + 0.05);
         } else {
           // 赤色のゆっくりした明滅（周期2.8秒）
           float bt = fract(uBeaconTime / 2.8 + beaconPhase);
           float wave = 0.5 + 0.5 * sin(bt * 6.28318 - 1.5708);
           beaconI = 0.06 + 0.94 * pow(wave, 2.2);
         }
         // 昼は弱く、夜に強く。消えている間も灯具としてわずかに見える
         float beaconGain = mix(0.18, 1.0, uBeaconNight);
         vBeaconColor = beaconCol * (0.04 + beaconI * beaconGain);
         // 遠景で消えないよう見かけの大きさの下限を保つ（上限つき）
         float beaconDist = distance(cameraPosition, beaconPos);
         float beaconScale = clamp(beaconDist * 0.0016, 1.0, 4.5);
         transformed *= beaconScale;`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBeaconColor;')
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec4 diffuseColor = vec4( vBeaconColor, opacity );',
      )
  }
  // 同じプログラムを全タイルで共有する（マテリアルは1つだけ作る）
  material.customProgramCacheKey = () => 'city-beacon'
  return {
    material,
    update(timeSec: number, night: number) {
      uniforms.uBeaconTime.value = timeSec
      uniforms.uBeaconNight.value = Math.min(1, Math.max(0, night))
    },
    dispose() {
      material.dispose()
    },
  }
}
