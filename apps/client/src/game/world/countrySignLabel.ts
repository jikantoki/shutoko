/**
 * カントリーサイン（境界標識）の板面の文字まわり。
 *
 * 実物（新宿区・埼玉県／川口市の標識写真）は白地の横長板に青い縁取りで、
 * 左に自治体の紋章、その右に地名（青文字）と小さい英字が入る。
 * ここでは英字表記と紋章の色・形の決め方だけを持ち、描画は CountrySigns.ts。
 * 紋章そのものの画像は持っていないので、自治体ごとに決まる幾何学的な
 * 紋章風の図案を描く（色は実物に寄せる: 区・市は青、埼玉県は赤など）。
 */

/** 都県名の英字（実物の標識表記に寄せる） */
const PREFECTURE_EN: Record<string, string> = {
  東京都: 'Tokyo Metropolis',
  埼玉県: 'Saitama Pref',
  神奈川県: 'Kanagawa Pref',
  千葉県: 'Chiba Pref',
}

/**
 * 市区町村名の英字。23区は実物どおり「〜 City」、
 * 政令市区は「Kawasaki City, Kawasaki Ward」の形。
 * 表に無い名前は接尾辞だけ落として返す（範囲を広げたときの劣化）。
 */
const MUNICIPALITY_EN: Record<string, string> = {
  三郷市: 'Misato City', 三鷹市: 'Mitaka City', 世田谷区: 'Setagaya City',
  中央区: 'Chuo City', 中野区: 'Nakano City', 八潮市: 'Yashio City',
  北区: 'Kita City', 千代田区: 'Chiyoda City', 台東区: 'Taito City',
  和光市: 'Wako City', 品川区: 'Shinagawa City', 墨田区: 'Sumida City',
  大田区: 'Ota City', 川口市: 'Kawaguchi City', 川崎市: 'Kawasaki City',
  市原市: 'Ichihara City', 市川市: 'Ichikawa City', 志木市: 'Shiki City',
  戸田市: 'Toda City', 文京区: 'Bunkyo City', 新宿区: 'Shinjuku City',
  新座市: 'Niiza City', 朝霞市: 'Asaka City', 杉並区: 'Suginami City',
  松戸市: 'Matsudo City', 板橋区: 'Itabashi City', 柏市: 'Kashiwa City',
  横浜市: 'Yokohama City', 武蔵野市: 'Musashino City', 江戸川区: 'Edogawa City',
  江東区: 'Koto City', 浦安市: 'Urayasu City', 渋谷区: 'Shibuya City',
  港区: 'Minato City', 狛江市: 'Komae City', 目黒区: 'Meguro City',
  練馬区: 'Nerima City', 船橋市: 'Funabashi City', 草加市: 'Soka City',
  荒川区: 'Arakawa City', 葛飾区: 'Katsushika City', 蕨市: 'Warabi City',
  袖ケ浦市: 'Sodegaura City', 西東京市: 'Nishitokyo City', 調布市: 'Chofu City',
  豊島区: 'Toshima City', 足立区: 'Adachi City',
  川崎市中原区: 'Kawasaki City, Nakahara Ward',
  川崎市多摩区: 'Kawasaki City, Tama Ward',
  川崎市宮前区: 'Kawasaki City, Miyamae Ward',
  川崎市川崎区: 'Kawasaki City, Kawasaki Ward',
  川崎市幸区: 'Kawasaki City, Saiwai Ward',
  川崎市高津区: 'Kawasaki City, Takatsu Ward',
  横浜市港北区: 'Yokohama City, Kohoku Ward',
  横浜市都筑区: 'Yokohama City, Tsuzuki Ward',
  横浜市青葉区: 'Yokohama City, Aoba Ward',
  横浜市鶴見区: 'Yokohama City, Tsurumi Ward',
}

/** 板に出す英字。都県名と市区町村名のどちらでも引ける */
export function countrySignEnglish(name: string): string {
  return PREFECTURE_EN[name] ?? MUNICIPALITY_EN[name] ?? name.replace(/[都道府県市区町村]$/, '')
}

/** 紋章の色。実物に寄せ、区・市は青、都県はそれぞれの色 */
export function countrySignEmblemColor(name: string): string {
  switch (name) {
    case '埼玉県': return '#c8102e' // 赤い県章
    case '東京都': return '#6a3d9a' // 都紋章の紫
    case '神奈川県': return '#1d4e9e'
    case '千葉県': return '#1d4e9e'
    default: return '#1d4e9e' // 区・市の紋章は青（新宿区の写真）
  }
}

/**
 * 紋章風図案の種類（0〜3）。名前から決定的に選ぶので、
 * 同じ自治体はいつも同じ図案になる。
 * 0: 花弁の輪 / 1: 二重の輪と中心 / 2: 菱の重なり / 3: 弧の組み合わせ
 */
export function countrySignEmblemKind(name: string): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  return (h >>> 0) % 4
}

/** 板の大きさと高さ（m）。実物は信号機と同程度の高さで車道上方に張り出す */
export const COUNTRY_PLATE_W = 2.3
/** 板1枚の高さ（1段・2段とも1枚ずつ吊るす） */
export const COUNTRY_PLATE_H = 0.68
/** 2段のときの板同士のすき間 */
export const COUNTRY_PLATE_GAP = 0.1
/** 下の板の下端の高さ（路面から。トラックの上を通る高さ） */
export const COUNTRY_PLATE_BOTTOM = 4.35
/**
 * 柱から板の中心までの張り出しの下限・上限（m）。
 * 張り出しは固定値にせず、板の中心が左端車線の上方に来るよう
 * 道路幅・車線位置から決める（countrySignPlateOverhang）。
 * 固定の約0.97m だと、柱が車道端から歩道側へ入っている分だけ
 * 板が歩道上にかかってしまう（2026-12-19 文京区境界のスクリーン
 * ショットで確認）。下限は板の左端が柱の近くに来る従来値、
 * 上限は道路幅データが車線数に対して広すぎる所でアームが
 * 異常に長くなるのを防ぐ（その場合も板は車道の左寄りの上に出る）。
 */
export const COUNTRY_PLATE_MIN_OVERHANG = COUNTRY_PLATE_W / 2 - 0.18
export const COUNTRY_PLATE_MAX_OVERHANG = 5.0

/**
 * 柱から板の中心までの張り出し（m）。
 * poleLat は柱の横位置、leftLaneLat は左端車線中心の横位置
 * （どちらも進む向きの右がプラス。RoadNetwork.laneOffset(e, 0)）。
 * 板の中心を左端車線の中心に合わせ、下限・上限で挟む。
 */
export function countrySignPlateOverhang(poleLat: number, leftLaneLat: number): number {
  return Math.min(
    COUNTRY_PLATE_MAX_OVERHANG,
    Math.max(COUNTRY_PLATE_MIN_OVERHANG, leftLaneLat - poleLat),
  )
}
