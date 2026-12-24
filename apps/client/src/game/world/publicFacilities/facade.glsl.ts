/**
 * 公共施設専用ファサードのシェーダー部品（R4 Muse52）。
 *
 * buildingMaterial.ts のフラグメントシェーダーへ文字列として差し込む。
 * 前提: hash / hash21 / vnoise / gridLine / rectMask が先に定義されていること。
 * 画像テクスチャは使わず、壁面の m 座標（uv）から目地・サッシ・腰壁・玄関・
 * 車庫シャッター等を手続き生成する（共有・メモリ追加なし、建物ごとのCanvasなし）。
 *
 * 外壁スタイル番号（buildingMaterial.ts の既存 0〜16 の続き）:
 *   17 校舎A 昭和〜平成初期（吹付タイル・黄ばみ・雨だれ強め）
 *   18 校舎B 外壁改修済み（淡ベージュ塗装・新しいサッシ）
 *   19 校舎C 新しいRC（灰白パネル・整った目地）
 *   20 体育館・スポーツ施設（大きな無窓壁＋上部採光窓）
 *   21 消防署・出張所（白灰＋赤の細いアクセント＋大型車庫）
 *   22 警察署（ベージュ/灰タイル・重厚な玄関）
 *   23 交番（小規模・正面ガラス・赤色灯）
 *   24 庁舎（水平連続窓・石材風低層部・長い庇）
 *   25 病院・診療所（白/クリーム・規則的な病室窓・車寄せ）
 *   26 図書館・公民館・汎用公共（低彩度タイル・大きな採光窓）
 *   27 公営住宅（規則的な住戸窓・外廊下帯、バルコニー/広告なし）
 *   28 学校付属棟（倉庫・部室・給食棟。波板/モルタル・小さな窓）
 */

export const PUBLIC_FACADE_GLSL = /* glsl */ `
  // 公共施設の詳細分類（publicFacility.ts と同じコード）から外壁スタイルを選ぶ。
  // 校舎は seed 乱数 r で A/B/C の3系統に分ける（同一建物内では統一される）。
  int publicStyleForKind(int kind, float r) {
    if (kind == 1 || kind == 2 || kind == 3 || kind == 4 || kind == 5 || kind == 6 || kind == 23) {
      return r < 0.38 ? 17 : (r < 0.74 ? 18 : 19);
    }
    if (kind == 7 || kind == 20) return 20;
    if (kind == 8) return 28;
    if (kind == 9 || kind == 10) return 21;
    if (kind == 11) return 22;
    if (kind == 12) return 23;
    if (kind == 13 || kind == 14 || kind == 15) return 24;
    if (kind == 16 || kind == 17 || kind == 24) return 25;
    if (kind == 21) return 27;
    if (kind >= 18) return 26;
    return -1;
  }

  bool publicIsSchool(int kind) {
    return kind == 1 || kind == 2 || kind == 3 || kind == 4 || kind == 5 ||
      kind == 6 || kind == 7 || kind == 8 || kind == 23;
  }

  // 深夜に残る点灯率（publicFacility.ts publicNightProfile と対応。
  // Muse35 の発光系統が使う litRatio/windowGlow へ係数として掛ける想定）
  float publicNightResidual(int kind) {
    if (publicIsSchool(kind)) return 0.05;
    if (kind == 9 || kind == 10) return 0.34;
    if (kind == 11) return 0.30;
    if (kind == 12) return 0.85;
    if (kind == 13 || kind == 14 || kind == 15) return 0.07;
    if (kind == 16 || kind == 24) return 0.42;
    if (kind == 17) return 0.08;
    if (kind == 21) return 0.18;
    return 0.10;
  }

  // 正面方向（玄関・消防車庫を置く面）。建物ごとの seed から決定的に4方向の
  // どれかを選び、その方向を向いた面にだけ玄関/車庫を描く（全側面に置かない）。
  // 道路との位置関係まではシェーダーで分からないため、データ生成側で正面方向を
  // 持てるようになったらここを置き換える（docs/r4-muse52.md 参照）。
  float publicFrontFace(vec3 n, float sd) {
    float a = floor(hash(vec3(sd * 16.0, 3.0, 7.0)) * 4.0) * 1.5707963;
    vec2 dir = vec2(cos(a), sin(a));
    float d = dot(normalize(n.xz + vec2(1e-4, 0.0)), dir);
    return smoothstep(0.62, 0.86, d);
  }

  // 腰壁・梁・柱・欄間・引き違いサッシ・階段室・玄関・車庫などの上描き。
  // pattern は既存シェーダーが描いた壁+窓。uv は壁面 m 座標、f/id は窓格子。
  vec3 publicFacadeOverlay(
    vec3 pattern, vec2 uv, vec2 f, vec2 id, vec4 win, int kind, int style,
    float bh, float floorH, float bayW, float sd, float day, float windowGlow,
    vec3 wallCol, vec3 light, vec3 n, float texFade
  ) {
    float front = publicFrontFace(n, sd);
    float floorFrac = fract(uv.y / floorH);
    float cellX = fract((uv.x + sd * 37.0) / bayW);

    // ---- 腰壁（窓下のコンクリート帯。学校は薄緑/薄青/灰、庁舎は石材風） ----
    if (style != 20 && style != 23) {
      vec3 waist = wallCol * 0.82;
      if (publicIsSchool(kind)) {
        float wh = hash(vec3(sd * 223.0, 1.0, 2.0));
        waist = wh < 0.4 ? vec3(0.42, 0.52, 0.46)
          : (wh < 0.72 ? vec3(0.42, 0.5, 0.56) : vec3(0.48, 0.48, 0.47));
        if (style == 17) waist *= vec3(1.04, 1.0, 0.9); // 古い校舎は黄ばむ
      } else if (style == 24) {
        waist = vec3(0.44, 0.4, 0.35);
      } else if (style == 25) {
        waist = vec3(0.55, 0.54, 0.5);
      } else if (style == 21) {
        waist = vec3(0.5, 0.51, 0.52);
      }
      float waistMask = step(floorFrac, win.z - 0.02) * step(0.06, floorFrac);
      // 1階は玄関/車庫を優先するので腰壁を弱める
      waistMask *= mix(0.35, 1.0, step(1.0, id.y));
      pattern = mix(pattern, waist * light * 1.55, waistMask * 0.55 * texFade);
      // 腰壁上端の水切り線
      float drip = 1.0 - smoothstep(0.0, 0.018, abs(floorFrac - win.z + 0.01));
      pattern *= 1.0 - 0.22 * drip * texFade;
    }

    // ---- 梁の水平帯と教室ごとの柱（規則的なRCフレーム） ----
    float beam = step(0.93, floorFrac);
    pattern = mix(pattern, wallCol * 1.12 * light, beam * 0.5 * texFade);
    pattern *= 1.0 - 0.2 * (1.0 - smoothstep(0.0, 0.02, abs(floorFrac - 0.925))) * texFade;
    float pillarW = style == 21 ? 0.09 : 0.055;
    float pillar = max(step(cellX, pillarW), step(1.0 - pillarW, cellX));
    if (style != 20) {
      pattern = mix(pattern, wallCol * 1.08 * light, pillar * 0.45 * texFade);
      pattern *= 1.0 - 0.16 * max(
        1.0 - smoothstep(0.0, 0.012, abs(cellX - pillarW)),
        1.0 - smoothstep(0.0, 0.012, abs(cellX - 1.0 + pillarW))) * texFade;
    }

    // ---- 窓のサッシ細部: 欄間窓・引き違いの中桟・型板ガラスの白み ----
    float inWinX = step(win.x, f.x) * step(f.x, win.y);
    float inWinY = step(win.z, f.y) * step(f.y, win.w);
    if (inWinX * inWinY > 0.5 && style != 20) {
      vec2 roomUv = vec2((f.x - win.x) / max(win.y - win.x, 0.01),
                         (f.y - win.z) / max(win.w - win.z, 0.01));
      // 公共施設のガラスは昼でも青灰色に沈め、壁との明暗差を出す
      pattern *= mix(1.0, 0.34, day);
      // 上部の欄間（横桟で区切られた小窓。型板ガラスで白っぽい）
      float transom = step(0.8, roomUv.y);
      vec3 frosted = vec3(0.4, 0.46, 0.48) * (0.12 + 0.62 * day) + vec3(1.0, 0.85, 0.6) * windowGlow * 0.1;
      pattern = mix(pattern, frosted, transom * 0.4 * texFade);
      float transomBar = 1.0 - smoothstep(0.0, 0.02, abs(roomUv.y - 0.8));
      // 引き違い窓の縦中桟（教室窓は3〜4枚、事務室は2枚）
      float panes = publicIsSchool(kind) ? 4.0 : (style == 25 ? 3.0 : 2.0);
      float mull = 1.0 - smoothstep(0.0, 0.016, abs(fract(roomUv.x * panes) - 0.5) - 0.484);
      vec3 sash = vec3(0.38, 0.4, 0.41) * (0.14 + 0.72 * day);
      pattern = mix(pattern, sash, max(transomBar, mull * 0.85) * texFade);
      // 窓の奥行き: 上辺の落影と下辺の明るい水切り
      pattern *= 1.0 - 0.28 * smoothstep(0.9, 1.0, roomUv.y) * texFade;
    }

    // ---- 階段室の縦長窓（学校・庁舎・病院。約27mごとに1か所） ----
    if ((publicIsSchool(kind) || style == 24 || style == 25) && bh >= 8.0) {
      float stairPeriod = 27.0;
      float sx = fract((uv.x + sd * 53.0) / stairPeriod) * stairPeriod;
      float stairWin = step(1.1, sx) * step(sx, 2.5) * step(2.2, uv.y) * step(uv.y, bh - 1.0);
      if (stairWin > 0.5) {
        float landing = step(fract(uv.y / floorH), 0.16);
        vec3 stairGlass = vec3(0.1, 0.14, 0.17) * (0.3 + 0.7 * day)
          + vec3(1.0, 0.86, 0.62) * windowGlow * 0.3; // 階段室は夜も控えめに点く
        stairGlass = mix(stairGlass, wallCol * 1.1 * light, landing);
        float bar = step(fract(uv.y / 1.05), 0.07);
        stairGlass = mix(stairGlass, vec3(0.5, 0.52, 0.53) * (0.14 + 0.72 * day), bar);
        pattern = mix(pattern, stairGlass, 0.92 * texFade);
      }
    }

    // ---- 雨樋・外壁配管（縦管。約18mごと＋建物端寄り） ----
    {
      float pipePeriod = 18.0;
      float px = fract((uv.x + sd * 71.0) / pipePeriod) * pipePeriod;
      float pipe = (1.0 - smoothstep(0.05, 0.09, abs(px - 0.35))) * step(0.4, uv.y) * step(uv.y, bh - 0.3);
      vec3 pipeCol = vec3(0.46, 0.47, 0.47) * (0.14 + 0.7 * day);
      pattern = mix(pattern, pipeCol, pipe * 0.8 * texFade);
      pattern *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.05, abs(px - 0.48))) * texFade;
    }

    // ---- 換気ルーバー（設備階・体育館・病院の上部） ----
    if (style == 20 || style == 25 || style == 24) {
      float louverBand = step(bh - 2.1, uv.y) * step(uv.y, bh - 0.9);
      float louverCell = step(0.12, fract((uv.x + sd * 31.0) / 3.6)) * step(fract((uv.x + sd * 31.0) / 3.6), 0.88);
      float slat = 0.45 + 0.55 * step(0.5, fract(uv.y * 6.0));
      vec3 louverCol = vec3(0.3, 0.32, 0.33) * (0.14 + 0.7 * day) * slat;
      pattern = mix(pattern, louverCol, louverBand * louverCell * 0.85 * texFade);
    }

    // ---- 消防署: 1階大型車庫（正面のみ）＋赤の細いアクセントライン ----
    if (style == 21 && front > 0.03) {
      float garageH = kind == 10 ? 4.2 : 4.9;
      float bayPeriod = kind == 10 ? 6.4 : 7.4;
      float gx = fract((uv.x + sd * 41.0) / bayPeriod) * bayPeriod;
      float shutterW = bayPeriod - 1.5;
      float inShutter = step(0.75, gx) * step(gx, 0.75 + shutterW) * step(0.12, uv.y) * step(uv.y, garageH);
      if (inShutter > 0.5) {
        // シャッターの横スラット＋巻き取り部＋下端の暗いすき間（奥行き）
        float slat = 0.72 + 0.28 * step(0.5, fract(uv.y * 4.2));
        vec3 shutter = vec3(0.56, 0.58, 0.6) * (0.16 + 0.68 * day) * slat;
        shutter *= 1.0 - 0.25 * step(garageH - 0.55, uv.y); // 巻き取りボックスの影
        float gap = 1.0 - smoothstep(0.12, 0.42, uv.y);
        shutter = mix(shutter, vec3(0.03, 0.035, 0.04) + vec3(1.0, 0.85, 0.6) * windowGlow * 0.18, gap);
        // 中央の縦継ぎ目と小窓列
        shutter *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.03, abs(gx - 0.75 - shutterW * 0.5)));
        float porthole = step(garageH - 1.25, uv.y) * step(uv.y, garageH - 0.85)
          * step(0.3, fract(gx / 1.45)) * step(fract(gx / 1.45), 0.72);
        shutter = mix(shutter, vec3(0.12, 0.17, 0.2) * (0.3 + 0.7 * day)
          + vec3(1.0, 0.85, 0.6) * windowGlow * 0.22, porthole * 0.9);
        pattern = mix(pattern, shutter, front * texFade);
      }
      // 車庫間の太いRC柱
      float rcPillar = max(step(gx, 0.75), step(0.75 + shutterW, gx)) * step(uv.y, garageH + 0.5);
      pattern = mix(pattern, wallCol * 1.14 * light, rcPillar * front * 0.6 * texFade);
      // 赤色の控えめなアクセントライン（車庫上部。建物全体は白・灰主体）
      float redLine = step(garageH + 0.55, uv.y) * step(uv.y, garageH + 0.85);
      pattern = mix(pattern, vec3(0.62, 0.1, 0.08) * (0.18 + 0.72 * day)
        + vec3(0.5, 0.06, 0.05) * windowGlow * 0.25, redLine * front * texFade);
    }

    // ---- 体育館: 大きな金属扉・非常口・折板の上端帯 ----
    if (style == 20) {
      float doorPeriod = 21.0;
      float dx = fract((uv.x + sd * 43.0) / doorPeriod) * doorPeriod;
      float bigDoor = step(8.6, dx) * step(dx, 12.4) * step(0.1, uv.y) * step(uv.y, 3.6) * front;
      if (bigDoor > 0.03) {
        float rib = 0.78 + 0.22 * step(0.5, fract(uv.x * 3.2));
        vec3 doorCol = vec3(0.44, 0.47, 0.48) * (0.16 + 0.68 * day) * rib;
        doorCol *= 1.0 - 0.32 * (1.0 - smoothstep(0.0, 0.03, abs(dx - 10.5)));
        pattern = mix(pattern, doorCol, bigDoor * texFade);
      }
      // 非常口（小さな扉＋上部の緑の誘導灯っぽい点。発光は控えめ）
      float exitDoor = step(16.8, dx) * step(dx, 17.8) * step(0.1, uv.y) * step(uv.y, 2.2);
      pattern = mix(pattern, vec3(0.36, 0.4, 0.4) * (0.16 + 0.68 * day), exitDoor * 0.9 * texFade);
      pattern += vec3(0.1, 0.7, 0.3) * step(16.95, dx) * step(dx, 17.65)
        * step(2.3, uv.y) * step(uv.y, 2.55) * windowGlow * 0.35;
      // 屋根下の通気帯（折板の縦リブ）
      float eave = step(bh - 1.1, uv.y);
      float fold = 0.72 + 0.28 * step(0.5, fract(uv.x * 2.6));
      pattern = mix(pattern, wallCol * 0.8 * light * fold, eave * texFade);
    }

    // ---- 学校付属棟: 大きな引き戸/シャッター＋小さな高窓 ----
    if (style == 28 && front > 0.03) {
      float dx = fract((uv.x + sd * 47.0) / 9.0) * 9.0;
      float shedDoor = step(2.6, dx) * step(dx, 6.2) * step(0.1, uv.y) * step(uv.y, 2.9);
      float slat = 0.74 + 0.26 * step(0.5, fract(uv.y * 5.0));
      pattern = mix(pattern, vec3(0.5, 0.52, 0.52) * (0.16 + 0.68 * day) * slat,
        shedDoor * front * texFade);
    }

    // ---- 玄関（正面のみ。庇・ガラス戸・銘板・掲示板・時計/赤色灯） ----
    if (front > 0.03 && style != 20 && style != 28) {
      float period = style == 23 ? 7.0
        : style == 21 ? 23.0
        : style == 22 ? 26.0
        : style == 24 ? 30.0
        : style == 25 ? 27.0
        : publicIsSchool(kind) ? 33.0 : 22.0;
      float ex = fract((uv.x + sd * 59.0) / period) * period;
      float doorHalf = style == 23 ? 1.5 : style == 24 || style == 25 ? 3.4 : 2.4;
      float doorH = style == 23 ? 2.6 : 3.3;
      float cx = period * 0.5;
      float inDoor = step(cx - doorHalf, ex) * step(ex, cx + doorHalf)
        * step(0.08, uv.y) * step(uv.y, doorH);
      if (inDoor > 0.5) {
        // 奥まった玄関の暗がり＋ガラス戸（夜は室内の明かり）
        float entranceLit = kind == 12 ? 0.85 : style == 21 || style == 22 || style == 25 ? 0.55 : 0.3;
        vec3 doorCol = vec3(0.05, 0.07, 0.09) * (0.35 + 0.65 * day)
          + vec3(1.0, 0.86, 0.62) * windowGlow * entranceLit * 0.5;
        float mull = step(fract((ex - cx + doorHalf) / 1.2), 0.07);
        float transom = step(doorH - 0.55, uv.y);
        doorCol = mix(doorCol, vec3(0.48, 0.5, 0.51) * (0.14 + 0.72 * day), max(mull, transom * 0.7));
        // 両脇の石材風の柱（警察署・庁舎は太め）
        float stonePillar = max(
          step(cx - doorHalf - 0.55, ex) * step(ex, cx - doorHalf),
          step(cx + doorHalf, ex) * step(ex, cx + doorHalf + 0.55));
        doorCol = mix(doorCol, vec3(0.5, 0.47, 0.42) * (0.16 + 0.68 * day), stonePillar);
        pattern = mix(pattern, doorCol, front * texFade);
      }
      // 玄関庇（コンクリートの薄い庇＋下の影＋夜の玄関灯）
      float canopyHalf = doorHalf + (style == 24 || style == 25 ? 2.2 : 1.1);
      float canopy = step(cx - canopyHalf, ex) * step(ex, cx + canopyHalf)
        * step(doorH + 0.12, uv.y) * step(uv.y, doorH + 0.42);
      pattern = mix(pattern, wallCol * 0.92 * light
        + vec3(1.0, 0.84, 0.58) * windowGlow * 0.22, canopy * front * texFade);
      float canopyShadow = step(cx - canopyHalf, ex) * step(ex, cx + canopyHalf)
        * step(doorH - 0.28, uv.y) * step(uv.y, doorH + 0.12);
      pattern *= 1.0 - 0.3 * canopyShadow * front * texFade;
      // 施設名の銘板（白い板＋文字っぽい横線。実名は施設名看板側が担う）
      float plate = step(cx + doorHalf + 0.85, ex) * step(ex, cx + doorHalf + 2.5)
        * step(1.35, uv.y) * step(uv.y, 2.25);
      if (plate > 0.5) {
        float lines = step(0.45, fract(uv.y * 4.5)) * step(0.14, fract((ex - cx) * 2.6))
          * step(fract((ex - cx) * 2.6), 0.86);
        vec3 plateCol = mix(vec3(0.78, 0.78, 0.76), vec3(0.14, 0.15, 0.17), lines * 0.85)
          * (0.18 + 0.68 * day);
        plateCol += vec3(1.0, 0.9, 0.7) * windowGlow * 0.12;
        pattern = mix(pattern, plateCol, front * texFade);
      }
      // 公共掲示板（ガラス張りの枠＋紙の白い面。広告ではない）
      float board = step(cx - doorHalf - 3.1, ex) * step(ex, cx - doorHalf - 1.0)
        * step(1.0, uv.y) * step(uv.y, 2.3);
      if (board > 0.5 && style != 23) {
        float papers = step(0.12, fract((ex - cx) * 2.2)) * step(fract((ex - cx) * 2.2), 0.88)
          * step(0.18, fract(uv.y * 2.4)) * step(fract(uv.y * 2.4), 0.82);
        vec3 boardCol = mix(vec3(0.3, 0.33, 0.34), vec3(0.82, 0.82, 0.8), papers)
          * (0.16 + 0.68 * day);
        pattern = mix(pattern, boardCol, front * 0.92 * texFade);
      }
      // 校舎正面の時計（学校のみ。白い円＋針）
      if (publicIsSchool(kind) && bh >= 8.0) {
        vec2 clockP = vec2(ex - cx, uv.y - (bh - 1.7));
        float clockFace = 1.0 - smoothstep(0.52, 0.58, length(clockP));
        float clockRim = smoothstep(0.44, 0.52, length(clockP)) * clockFace;
        float hands = max(
          (1.0 - smoothstep(0.03, 0.05, abs(clockP.x + clockP.y * 0.4))) * step(0.0, clockP.y),
          (1.0 - smoothstep(0.03, 0.05, abs(clockP.y - clockP.x * 0.25))) * step(0.0, clockP.x));
        vec3 clockCol = mix(vec3(0.85, 0.85, 0.83), vec3(0.12, 0.13, 0.15),
          max(clockRim, hands * step(length(clockP), 0.44))) * (0.18 + 0.68 * day);
        pattern = mix(pattern, clockCol, clockFace * front * texFade);
      }
      // 交番の赤色灯と「交番」表示帯（emissive は控えめ、新規ライトなし）
      if (kind == 12) {
        float lamp = 1.0 - smoothstep(0.16, 0.24, length(vec2(ex - (cx + doorHalf + 0.5), uv.y - 3.05)));
        pattern = mix(pattern, vec3(0.72, 0.08, 0.06) * (0.25 + 0.55 * day)
          + vec3(1.0, 0.12, 0.08) * windowGlow * 0.55, lamp * front);
        float kobanBand = step(cx - doorHalf, ex) * step(ex, cx + doorHalf)
          * step(2.72, uv.y) * step(uv.y, 3.22);
        float glyphs = step(0.2, fract((ex - cx + doorHalf) * 1.4))
          * step(fract((ex - cx + doorHalf) * 1.4), 0.8)
          * step(0.25, fract(uv.y * 2.2)) * step(fract(uv.y * 2.2), 0.75);
        vec3 bandCol = mix(vec3(0.8, 0.8, 0.78), vec3(0.1, 0.16, 0.34), glyphs)
          * (0.2 + 0.62 * day) + vec3(0.9, 0.92, 0.95) * windowGlow * 0.3;
        pattern = mix(pattern, bandCol, kobanBand * front * texFade);
      }
      // 病院の救急入口表示（赤十字の小さい板。所属の捏造ではなく医療施設の記号）
      if (style == 25) {
        vec2 crossP = vec2(ex - (cx + doorHalf + 1.6), uv.y - 3.1);
        float cross = max(
          step(abs(crossP.x), 0.11) * step(abs(crossP.y), 0.34),
          step(abs(crossP.y), 0.11) * step(abs(crossP.x), 0.34));
        float crossPlate = step(abs(crossP.x), 0.46) * step(abs(crossP.y), 0.46);
        vec3 crossCol = mix(vec3(0.84, 0.84, 0.82), vec3(0.72, 0.1, 0.1), cross)
          * (0.18 + 0.68 * day) + vec3(1.0, 0.9, 0.85) * windowGlow * 0.18;
        pattern = mix(pattern, crossCol, crossPlate * front * texFade);
      }
      // 庁舎の旗掲揚ポール（細い縦線＋小さな旗。玄関脇）
      if (style == 24) {
        float poleX = cx - doorHalf - 4.2;
        float pole = (1.0 - smoothstep(0.03, 0.06, abs(ex - poleX))) * step(0.2, uv.y) * step(uv.y, 8.6);
        pattern = mix(pattern, vec3(0.55, 0.57, 0.58) * (0.16 + 0.7 * day), pole * front * texFade);
        float flag = step(poleX, ex) * step(ex, poleX + 1.5) * step(7.5, uv.y) * step(uv.y, 8.45);
        pattern = mix(pattern, vec3(0.82, 0.82, 0.8) * (0.18 + 0.68 * day), flag * front * 0.9 * texFade);
      }
    }

    // ---- 経年変化（適度に。廃墟化はしない） ----
    // 窓下の雨だれは既存シェーダーの sillStreak が担う。ここでは庇下・換気口周りの
    // 黒ずみと、古い校舎（style17）の黄ばみ・補修跡を足す。
    if (style == 17) {
      float repairPatch = step(0.86, hash21(floor(uv / vec2(3.6, floorH)) + sd * 17.0));
      pattern *= 1.0 - 0.07 * repairPatch * texFade;
      pattern *= vec3(1.03, 1.0, 0.94);
    }
    float underEave = smoothstep(bh - 1.4, bh - 0.35, uv.y);
    pattern *= 1.0 - 0.13 * underEave * texFade;
    return pattern;
  }
`
