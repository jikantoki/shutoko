/**
 * 緑看板（門型）を立てる分岐か。首都高本線（motorway・ランプでない）の
 * 分岐だけ。一般道の二又分岐にも立てていたため、制限40km/h の一般道に
 * 高速道路式の緑色門型案内標識が立っていた（2026-12-24 東部センター通り
 * の実画面）。一般道の案内は青看板が担当する。
 */
export function isGreenSignFork(main: { kind: string; link: boolean }): boolean {
  return main.kind === 'motorway' && !main.link
}
