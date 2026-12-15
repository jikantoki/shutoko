/**
 * Android（Capacitor）アプリを「向き固定なし＋フルスクリーン」にするためのパッチ。
 *
 * android/ フォルダは `npx cap add android` で生成されるものでリポジトリには入っていないため、
 * `npm run android:sync` の最後にこのスクリプトで生成物へ以下を当てる（何度実行しても同じ結果になる）。
 *
 * 1. AndroidManifest.xml の MainActivity の向き固定を外す
 *    （android:screenOrientation="unspecified"。トップ・ログイン・設定は縦画面、
 *     プレイだけ LandscapeGate が横向きを促すため、アプリ全体では固定しない）
 * 2. AndroidManifest.xml に必要な権限だけを定義する
 *    （INTERNET / ACCESS_NETWORK_STATE / WAKE_LOCK。理由は docs/development.md の
 *     「Android 版（Capacitor）」。通知・位置情報など使わない権限は入れない）と、
 *    自宅サーバーへの ws:// 接続のための usesCleartextTraffic="true"
 * 3. compileSdk を 37、targetSdk を 36（Android 16）に固定する
 *    （android/variables.gradle と、数値が直書きされている場合の app/build.gradle。
 *     Capacitor 9.1.1 の androidx.core 1.19.1 が compileSdk 37 以上を要求するため
 *     compileSdk だけ 37 にし、実行時の挙動を決める targetSdk は 36 のままにする）
 * 4. app/build.gradle の applicationId を xyz.enoki.shutoko に固定する
 *    （正本は capacitor.config.ts の appId。生成し直してもずれないようにする）
 *    あわせて versionName / versionCode を apps/client/package.json の version
 *    （正本。Electron のインストーラー名と GitHub Releases のタグもここから作る）に
 *    合わせる。versionCode は major×10000＋minor×100＋patch（例: 0.1.1 → 101）
 * 5. MainActivity.java に、ステータスバーとナビゲーションバーを隠す処理
 *    （端からスワイプすると一時的に出る没入モード）と、WebView の
 *    オートフィル有効化（ログイン情報の入力候補）
 * 6. App Links とログイン情報共有のための紐付け
 *    （MainActivity の intent-filter autoVerify で https://shutoko.enoki.xyz を
 *     アプリで開けるようにし、asset_statements でサイト側の
 *     /.well-known/assetlinks.json を参照する。サイト側ファイルの正本は
 *     apps/client/public/.well-known/assetlinks.json で、署名証明書の
 *     SHA-256 フィンガープリントを入れてデプロイする必要がある）
 *
 * MainActivity.java が生成直後の形（空のクラス、または Capacitor 9 のテンプレートの
 * EdgeToEdge.enable(this) だけの onCreate）でない（手で書き換えている）場合は上書きせず、
 * 警告だけ出して終わる。その場合は README の「Android 版」の手順で手作業で入れること。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const mainDir = join(clientDir, 'android', 'app', 'src', 'main')
const manifestPath = join(mainDir, 'AndroidManifest.xml')

if (!existsSync(manifestPath)) {
  console.log('[patch-android] android/ がまだ無いため何もしません（先に npx cap add android）')
  process.exit(0)
}

// ---- 1. AndroidManifest.xml: 向き固定を外す ----
{
  const before = readFileSync(manifestPath, 'utf8')
  // MainActivity の <activity ...> タグ（複数行にまたがることがある）を探す
  const activityRe = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s
  const m = before.match(activityRe)
  if (!m) {
    console.warn('[patch-android] AndroidManifest.xml に .MainActivity が見つかりません。向き固定の解除は手作業で入れてください')
  } else {
    let tag = m[0]
    if (/android:screenOrientation="[^"]*"/.test(tag)) {
      tag = tag.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="unspecified"')
    } else {
      // 向き指定が無ければ既定（unspecified）でよいので足さない
    }
    const after = before.replace(m[0], tag)
    if (after !== before) {
      writeFileSync(manifestPath, after)
      console.log(
        '[patch-android] AndroidManifest.xml: MainActivity の向き固定を外しました' +
          '（unspecified。仕様どおりで、プレイ中だけ LandscapeGate が横向きに固定します）',
      )
    } else {
      console.log(
        '[patch-android] AndroidManifest.xml: 向き固定なし（仕様どおり。' +
          'トップ・ログイン・設定は縦画面、プレイ中だけ LandscapeGate が横向きに固定します）',
      )
    }
  }
}

// ---- 2. AndroidManifest.xml: 必要な権限と cleartext ----
{
  // ゲームの実機能から必要なものだけ。通知・位置情報・カメラ等は使わないので入れない
  const permissions = [
    'android.permission.INTERNET', // ゲームサーバー（WebSocket）とアカウントAPIへの接続
    'android.permission.ACCESS_NETWORK_STATE', // オンライン／オフラインの判定
    'android.permission.WAKE_LOCK', // プレイ中に画面を消さない（Screen Wake Lock）
  ]
  let after = readFileSync(manifestPath, 'utf8')
  const before = after
  for (const name of permissions) {
    if (!after.includes(`android:name="${name}"`)) {
      const tag = `    <uses-permission android:name="${name}" />\n`
      // </manifest> の直前に入れる（生成直後の形でも手で足した形でも同じ場所に寄る）
      after = after.replace(/<\/manifest>/, `${tag}</manifest>`)
      console.log(`[patch-android] AndroidManifest.xml: 権限 ${name} を追加しました`)
    }
  }
  // 自宅サーバーへ ws://（暗号化なし）でつなぐため cleartext を許可する
  // （capacitor.config.ts の server.cleartext: true と対。理由は docs 参照）
  const appRe = /<application\b[^>]*>/s
  const app = after.match(appRe)
  if (!app) {
    console.warn('[patch-android] AndroidManifest.xml に <application> が見つかりません。usesCleartextTraffic は手作業で入れてください')
  } else if (/android:usesCleartextTraffic="[^"]*"/.test(app[0])) {
    after = after.replace(app[0], app[0].replace(/android:usesCleartextTraffic="[^"]*"/, 'android:usesCleartextTraffic="true"'))
  } else {
    after = after.replace(app[0], app[0].replace(/<application\b/, '<application\n        android:usesCleartextTraffic="true"'))
  }
  if (after !== before) {
    writeFileSync(manifestPath, after)
    console.log('[patch-android] AndroidManifest.xml: 権限と usesCleartextTraffic="true" を定義しました')
  } else {
    console.log('[patch-android] AndroidManifest.xml: 権限と cleartext は定義済みです')
  }
}

// ---- 3・4. compileSdk 37 / targetSdk 36 と applicationId・バージョンの固定 ----
{
  const APP_ID = 'xyz.enoki.shutoko' // 正本は capacitor.config.ts の appId
  // Capacitor 9.1.1 同梱の androidx.core:core / core-ktx 1.19.1 は
  // compileSdk 37 以上でコンパイルすることを要求する（AAR metadata チェック）。
  // compileSdk は使えるAPIの上限で、targetSdk（実行時の挙動の対象）とは別に上げられるため、
  // compileSdk だけ 37 にし、targetSdk は 36（Android 16）のままにする。
  const COMPILE_SDK = 37
  const TARGET_SDK = 36 // Android 16

  // variables.gradle: Capacitor テンプレートの compileSdkVersion / targetSdkVersion
  const variablesPath = join(clientDir, 'android', 'variables.gradle')
  if (existsSync(variablesPath)) {
    const before = readFileSync(variablesPath, 'utf8')
    const after = before
      .replace(/(compileSdkVersion\s*=\s*)\d+(?:\.\d+)?/, `$1${COMPILE_SDK}`)
      .replace(/(targetSdkVersion\s*=\s*)\d+(?:\.\d+)?/, `$1${TARGET_SDK}`)
    if (after !== before) {
      writeFileSync(variablesPath, after)
      console.log(
        `[patch-android] variables.gradle: compileSdk を ${COMPILE_SDK}、targetSdk を ${TARGET_SDK} にしました`,
      )
    } else {
      console.log(
        `[patch-android] variables.gradle: compileSdk は ${COMPILE_SDK}、targetSdk は ${TARGET_SDK} です`,
      )
    }
  } else {
    console.warn('[patch-android] android/variables.gradle が見つかりません。SDK の固定は手作業で入れてください')
  }

  // app/build.gradle: applicationId の固定と、SDK が数値で直書きされている場合の固定
  // （rootProject.ext.compileSdkVersion 等の参照は variables.gradle 側で効くので触らない）
  const buildGradlePath = join(clientDir, 'android', 'app', 'build.gradle')
  if (existsSync(buildGradlePath)) {
    // バージョンの正本は apps/client/package.json の version。
    // Electron のインストーラー名（Shutoko Drive Setup <version>.exe）と
    // GitHub Releases のタグ（v<version>）もここから作るので、Android も揃える。
    // versionCode は major×10000＋minor×100＋patch（例: 0.1.1 → 101）で、
    // version を上げるたびに必ず増える
    const clientPkg = JSON.parse(readFileSync(join(clientDir, 'package.json'), 'utf8'))
    const versionName = clientPkg.version
    const versionParts = String(versionName).split('.').map((n) => Number.parseInt(n, 10))
    const versionCode =
      versionParts.length === 3 && versionParts.every((n) => Number.isInteger(n) && n >= 0)
        ? versionParts[0] * 10000 + versionParts[1] * 100 + versionParts[2]
        : null
    if (versionCode === null) {
      console.warn(
        `[patch-android] apps/client/package.json の version「${versionName}」から versionCode を作れません。` +
          'versionName / versionCode は手作業で入れてください',
      )
    }
    const before = readFileSync(buildGradlePath, 'utf8')
    let after = before
      .replace(/(applicationId\s+)"[^"]*"/, `$1"${APP_ID}"`)
      .replace(/(compileSdk(?:Version)?\s+)\d+(?:\.\d+)?/, `$1${COMPILE_SDK}`)
      .replace(/(targetSdk(?:Version)?\s+)\d+(?:\.\d+)?/, `$1${TARGET_SDK}`)
    if (versionCode !== null) {
      // versionCode 101 / versionCode = 101、versionName "0.1.1" / versionName = "0.1.1" の両形
      const withCode = after.replace(/(versionCode\s*=?\s*)\d+/, `$1${versionCode}`)
      const withName = withCode.replace(/(versionName\s*=?\s*)"[^"]*"/, `$1"${versionName}"`)
      if (!/versionCode\s*=?\s*\d+/.test(after) || !/versionName\s*=?\s*"[^"]*"/.test(after)) {
        console.warn(
          '[patch-android] app/build.gradle に versionCode / versionName が見つかりません。' +
            `手作業で versionCode ${versionCode} / versionName "${versionName}" を入れてください`,
        )
      }
      after = withName
    }
    // Capacitor 9 のテンプレートは app/build.gradle に targetSdk の行が無く、
    // そのままだと targetSdk が compileSdk（37）扱いになってしまうため、
    // 無い場合は defaultConfig の minSdkVersion の次に参照を足して 36 に固定する
    if (!/targetSdk(?:Version)?\s/.test(after)) {
      after = after.replace(
        /(\n(\s*)minSdk(?:Version)?\s+[^\n]*)/,
        `$1\n$2targetSdkVersion rootProject.ext.targetSdkVersion`,
      )
    }
    if (after !== before) {
      writeFileSync(buildGradlePath, after)
      console.log(
        `[patch-android] app/build.gradle: applicationId=${APP_ID}、` +
          `compileSdk ${COMPILE_SDK} / targetSdk ${TARGET_SDK}、` +
          `versionName ${versionName} / versionCode ${versionCode} に固定しました`,
      )
    } else {
      console.log(
        `[patch-android] app/build.gradle: applicationId=${APP_ID}、` +
          `compileSdk ${COMPILE_SDK} / targetSdk ${TARGET_SDK}、` +
          `versionName ${versionName} / versionCode ${versionCode} です`,
      )
    }
  } else {
    console.warn('[patch-android] android/app/build.gradle が見つかりません。applicationId と SDK の固定は手作業で入れてください')
  }
}

// ---- 5. MainActivity.java: フルスクリーン（没入モード） ----
function findMainActivity(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findMainActivity(path)
      if (found) return found
    } else if (entry.name === 'MainActivity.java') {
      return path
    }
  }
  return null
}

const javaDir = join(mainDir, 'java')
const mainActivityPath = existsSync(javaDir) ? findMainActivity(javaDir) : null
if (!mainActivityPath) {
  console.warn('[patch-android] MainActivity.java が見つかりません。フルスクリーン化は手作業で入れてください')
} else {
  const before = readFileSync(mainActivityPath, 'utf8')
  // 生成直後の形だけを置き換える。Capacitor 9 のテンプレートは空のクラスではなく
  // onCreate で EdgeToEdge.enable(this) を呼ぶ形なので、それも生成直後として認める
  // （空のクラスだけを見ていた頃は、生成直後でも「手作業で書き換えられている」と誤判定していた）。
  // それ以外のコード（フィールド・メソッド・文）が入っていれば手作業とみなして上書きしない。
  const generatedRe =
    /^\s*package\s+[\w.]+;\s*(?:import\s+[\w.*]+;\s*)*public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*(?:@Override\s+(?:protected|public)\s+void\s+onCreate\s*\(\s*Bundle\s+(\w+)\s*\)\s*\{\s*super\.onCreate\(\1\);\s*(EdgeToEdge\.enable\(this\);)?\s*\}\s*)?\}\s*$/
  const generated = before.match(generatedRe)
  if (before.includes('hideSystemBars')) {
    if (before.includes('enableAutofill')) {
      console.log('[patch-android] MainActivity.java: すでにフルスクリーン＋オートフィル対応です')
    } else {
      // 旧パッチ適用済みの形。onCreate の hideSystemBars(); の次に呼び出しを足し、
      // hideSystemBars メソッドの前に enableAutofill メソッドを足す
      const after = before
        .replace(
          /(\n(\s*)hideSystemBars\(\);)/,
          `$1\n$2enableAutofill();`,
        )
        .replace(
          /(\n\s*private void hideSystemBars\(\))/,
          `\n    // ログイン画面で保存済みログイン情報（shutoko.enoki.xyz）の入力候補を出す
    private void enableAutofill() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getBridge().getWebView().setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        }
    }
$1`,
        )
      if (after !== before && after.includes('enableAutofill();')) {
        writeFileSync(mainActivityPath, after)
        console.log('[patch-android] MainActivity.java: オートフィル有効化を追加しました')
      } else {
        console.warn('[patch-android] MainActivity.java へオートフィル有効化を足せませんでした。手作業で入れてください')
      }
    }
  } else if (generated) {
    // package 行はそのまま使う。テンプレートに EdgeToEdge があった場合は消さずに残す
    const pkg = before.match(/^package\s+[\w.]+;/m)?.[0] ?? ''
    const edgeToEdge = Boolean(generated[2])
    const after = `${pkg}

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
${edgeToEdge ? '\nimport androidx.activity.EdgeToEdge;\n' : ''}
import com.getcapacitor.BridgeActivity;

// 画面向きは固定しない（プレイだけ横向きを促す）。ここではステータスバーと
// ナビゲーションバーを隠してフルスクリーンにする（端からスワイプで一時表示）。
// apps/client/scripts/patch-android.mjs が生成した内容。
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);${edgeToEdge ? '\n        EdgeToEdge.enable(this);' : ''}
        hideSystemBars();
        enableAutofill();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    // ログイン画面で保存済みログイン情報（shutoko.enoki.xyz）の入力候補を出す
    private void enableAutofill() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getBridge().getWebView().setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        }
    }

    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
    }
}
`
    writeFileSync(mainActivityPath, after)
    console.log('[patch-android] MainActivity.java: フルスクリーン（没入モード）にしました')
  } else {
    console.warn(
      '[patch-android] MainActivity.java が手作業で書き換えられているため上書きしません。' +
        'README の「Android 版」の手順でフルスクリーン化を入れてください',
    )
  }
}

// ---- 6. App Links（https://shutoko.enoki.xyz をアプリで開く）とログイン情報共有 ----
{
  const HOST = 'shutoko.enoki.xyz'
  let after = readFileSync(manifestPath, 'utf8')
  const before = after

  // MainActivity の intent-filter（autoVerify）。Android がサイト側の
  // /.well-known/assetlinks.json を検証し、合えばリンクを直接アプリで開く
  if (!after.includes(`android:host="${HOST}"`)) {
    const activityRe = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s
    const m = after.match(activityRe)
    const closeAt = m ? after.indexOf('</activity>', m.index) : -1
    if (!m || closeAt < 0) {
      console.warn('[patch-android] AndroidManifest.xml に .MainActivity が見つかりません。App Links の intent-filter は手作業で入れてください')
    } else {
      const intentFilter = `<intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="${HOST}" />
            </intent-filter>
        `
      after = after.slice(0, closeAt) + intentFilter + after.slice(closeAt)
      console.log(`[patch-android] AndroidManifest.xml: App Links（https://${HOST}）の intent-filter を追加しました`)
    }
  }

  // ログイン情報共有（Digital Asset Links）の参照。実体は strings.xml の
  // asset_statements で、サイト側 assetlinks.json の場所を指す
  if (!after.includes('android:name="asset_statements"')) {
    if (after.includes('</application>')) {
      after = after.replace(
        /<\/application>/,
        '<meta-data android:name="asset_statements" android:resource="@string/asset_statements" />\n    </application>',
      )
      console.log('[patch-android] AndroidManifest.xml: asset_statements の meta-data を追加しました')
    } else {
      console.warn('[patch-android] AndroidManifest.xml に </application> が見つかりません。asset_statements は手作業で入れてください')
    }
  }
  if (after !== before) writeFileSync(manifestPath, after)

  // strings.xml の asset_statements（サイト側 assetlinks.json への参照）
  const valuesDir = join(mainDir, 'res', 'values')
  const stringsPath = join(valuesDir, 'strings.xml')
  const statement =
    '    <string name="asset_statements" translatable="false">' +
    `[{\\"include\\": \\"https://${HOST}/.well-known/assetlinks.json\\"}]</string>\n`
  if (!existsSync(stringsPath)) {
    mkdirSync(valuesDir, { recursive: true })
    writeFileSync(
      stringsPath,
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${statement}</resources>\n`,
    )
    console.log('[patch-android] strings.xml を作り、asset_statements を定義しました')
  } else {
    const stringsBefore = readFileSync(stringsPath, 'utf8')
    let stringsAfter
    if (/<string name="asset_statements"[^>]*>[\s\S]*?<\/string>/.test(stringsBefore)) {
      stringsAfter = stringsBefore.replace(
        /[ \t]*<string name="asset_statements"[^>]*>[\s\S]*?<\/string>\n?/,
        statement,
      )
    } else if (stringsBefore.includes('</resources>')) {
      stringsAfter = stringsBefore.replace(/<\/resources>/, `${statement}</resources>`)
    } else {
      stringsAfter = stringsBefore
      console.warn('[patch-android] strings.xml に </resources> が見つかりません。asset_statements は手作業で入れてください')
    }
    if (stringsAfter !== stringsBefore) {
      writeFileSync(stringsPath, stringsAfter)
      console.log('[patch-android] strings.xml: asset_statements を定義しました')
    } else if (stringsAfter.includes('asset_statements')) {
      console.log('[patch-android] App Links と asset_statements は定義済みです')
    }
  }
}

