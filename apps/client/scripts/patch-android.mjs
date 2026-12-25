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
 * 4. app/build.gradle の applicationId と namespace を xyz.enoki.kei に固定する
 *    （正本は capacitor.config.ts の appId。生成し直してもずれないようにする。
 *     2026-12-25 に旧アプリIDから変更したため、既存 android/ の Java
 *     パッケージ（MainActivity 等）も xyz.enoki.kei 配下へ移す。Android では
 *     旧アプリとは別アプリ扱いになり、ログイン・端末設定は引き継がれない）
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
 * 7. MainActivity.java に、WebView レンダラ異常終了（onRenderProcessGone）と
 *    メモリ逼迫（onTrimMemory）からの省メモリ復帰
 *    （フラグを SharedPreferences に記録して Activity を再生成し、Web 側
 *     androidRecovery.ts が既存の省メモリ起動チェックポイントへ書き換えて
 *     次回プレイを低画質固定にする。android:largeHeap は WebView の
 *     レンダラプロセスには効かないため入れない）
 * 8. アプリ名（ランチャー／タスク表示名）を Kei Drive に固定する
 *    （正本は capacitor.config.ts の appName。cap add 時点の旧名が既存
 *     android/ の strings.xml / AndroidManifest.xml に残り、cap sync では
 *     更新されないため、ここで毎回揃える）
 *
 * MainActivity.java が生成直後の形（空のクラス、または Capacitor 9 のテンプレートの
 * EdgeToEdge.enable(this) だけの onCreate）でない（手で書き換えている）場合は上書きせず、
 * 警告だけ出して終わる。その場合は README の「Android 版」の手順で手作業で入れること。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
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
  const APP_ID = 'xyz.enoki.kei' // 正本は capacitor.config.ts の appId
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
    // Electron のインストーラー名（Kei Drive Setup <version>.exe）と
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
      .replace(/(applicationId\s*=?\s*)"[^"]*"/, `$1"${APP_ID}"`)
      .replace(/(namespace\s*=?\s*)"[^"]*"/, `$1"${APP_ID}"`)
      .replace(/(namespace\s*=?\s*)'[^']*'/, `$1'${APP_ID}'`)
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

// ---- 4b. Java パッケージをアプリID（xyz.enoki.kei）配下へ移す ----
// 2026-12-25 のアプリID変更前（旧ID）で cap add した既存 android/ では、
// MainActivity.java が旧パッケージ配下に残る。applicationId だけ変えると
// AndroidManifest の ".MainActivity" が新ID配下を探して起動できなくなるため、
// 旧パッケージ配下の .java を package 宣言ごと新パッケージへ移す（冪等）。
{
  const APP_ID = 'xyz.enoki.kei' // 正本は capacitor.config.ts の appId
  const OLD_PACKAGE = 'xyz.enoki.' + 'shutoko' // 変更前のアプリID（移行元）
  const javaRoot = join(mainDir, 'java')
  const collectJava = (dir) => {
    const found = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) found.push(...collectJava(path))
      else if (entry.name.endsWith('.java')) found.push(path)
    }
    return found
  }
  if (existsSync(javaRoot)) {
    let moved = 0
    for (const path of collectJava(javaRoot)) {
      const before = readFileSync(path, 'utf8')
      const pkgMatch = before.match(/^package\s+([\w.]+);/m)
      if (!pkgMatch || (pkgMatch[1] !== OLD_PACKAGE && !pkgMatch[1].startsWith(`${OLD_PACKAGE}.`))) {
        continue
      }
      const newPkg = APP_ID + pkgMatch[1].slice(OLD_PACKAGE.length)
      const destDir = join(javaRoot, ...newPkg.split('.'))
      const destPath = join(destDir, relative(dirname(path), path))
      mkdirSync(destDir, { recursive: true })
      writeFileSync(destPath, before.replace(/^package\s+[\w.]+;/m, `package ${newPkg};`))
      if (destPath !== path) rmSync(path)
      moved += 1
      // 空になった旧パッケージのフォルダを java/ まで遡って掃除する
      let dir = dirname(path)
      while (dir !== javaRoot && dir.startsWith(javaRoot + sep)) {
        try {
          rmdirSync(dir)
        } catch {
          break // 空でなければ残す
        }
        dir = dirname(dir)
      }
    }
    if (moved > 0) {
      console.log(`[patch-android] Java パッケージ ${moved} ファイルを ${APP_ID} 配下へ移しました`)
    } else {
      console.log(`[patch-android] Java パッケージは ${APP_ID} 配下です`)
    }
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

// ---- 7. MainActivity.java: レンダラ異常終了・メモリ逼迫からの省メモリ復帰 ----
// 生成直後テンプレートと旧パッチ適用済みの両方へ同じ内容を注入するため、
// import 群とメソッド群をここに1つだけ持つ。Web 側の受け口は
// apps/client/src/androidRecovery.ts（window.ShutokoNative.consumeRendererGoneFlag）
const RECOVERY_IMPORTS = `import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.WebViewListener;
`

const RECOVERY_METHODS = `
    // ---- レンダラ異常終了・メモリ逼迫からの省メモリ復帰 ----
    // WebView のレンダラプロセスが OOM 等で死ぬと、未処理だとアプリ本体も
    // 道連れで落ちる（onRenderProcessGone で true を返さない場合の既定動作）。
    // ここでフラグを SharedPreferences に記録して Activity を再生成し、
    // Web 側（androidRecovery.ts）がフラグを既存の省メモリ起動
    // チェックポイント（shutoko.loadingCheckpoint）へ書き換えて、
    // 次回プレイを設定の画質に関わらず低画質固定にする。
    // レンダラが死んだ時点では localStorage へ書けないため、この二段構えにする
    private static final String RECOVERY_PREFS = "shutoko_recovery";
    private static final String KEY_RENDERER_GONE = "renderer_gone";
    private static final String KEY_CRASH_COUNT = "crash_count";
    private static final String KEY_LAST_CRASH_AT = "last_crash_at";
    private boolean rendererGoneHandled = false;

    // Web 側へフラグを渡す JavascriptInterface。返すのはフラグ文字列だけで、
    // 取り出したら消す。読み込まれるのは同梱ページと自サイトのリンクだけ
    public class RecoveryBridge {
        @JavascriptInterface
        public String consumeRendererGoneFlag() {
            SharedPreferences prefs = getSharedPreferences(RECOVERY_PREFS, Context.MODE_PRIVATE);
            String flag = prefs.getString(KEY_RENDERER_GONE, "");
            if (flag != null && !flag.isEmpty()) {
                prefs.edit().remove(KEY_RENDERER_GONE).apply();
            }
            return flag == null ? "" : flag;
        }
    }

    private void installRendererRecovery() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().addJavascriptInterface(new RecoveryBridge(), "ShutokoNative");
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return handleRendererGone(view, detail != null && detail.didCrash());
            }
        });
    }

    private boolean handleRendererGone(WebView view, boolean didCrash) {
        if (rendererGoneHandled) return true;
        rendererGoneHandled = true;
        long now = System.currentTimeMillis();
        SharedPreferences prefs = getSharedPreferences(RECOVERY_PREFS, Context.MODE_PRIVATE);
        long last = prefs.getLong(KEY_LAST_CRASH_AT, 0);
        int count = (now - last < 5 * 60 * 1000L) ? prefs.getInt(KEY_CRASH_COUNT, 0) + 1 : 1;
        String flag = "{\\"didCrash\\":" + didCrash + ",\\"at\\":" + now + ",\\"count\\":" + count
                + ",\\"reason\\":\\"rendererGone\\"}";
        // commit: プロセスごと死ぬ前に確実に残す（apply の非同期書き込みでは間に合わない）
        prefs.edit().putString(KEY_RENDERER_GONE, flag)
                .putInt(KEY_CRASH_COUNT, count).putLong(KEY_LAST_CRASH_AT, now).commit();
        Log.w("Shutoko", "WebView renderer gone (didCrash=" + didCrash + ", count=" + count + ")");
        // 死んだ WebView は破棄するのが onRenderProcessGone で true を返すときの約束
        try {
            if (view != null) {
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                view.destroy();
            }
        } catch (Exception ignored) {
        }
        if (count >= 4) {
            // 短時間に繰り返し落ちる場合は再生成ループを避けて終了する。
            // フラグは残るので、次に手で起動したときは省メモリ（低画質）になる
            finish();
        } else {
            recreate();
        }
        return true;
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE) {
            // バックグラウンドで殺されそうな状態。次回起動を省メモリにする
            // （既にレンダラ異常終了のフラグが有ればそちらを優先して残す）
            long now = System.currentTimeMillis();
            SharedPreferences prefs = getSharedPreferences(RECOVERY_PREFS, Context.MODE_PRIVATE);
            if (!prefs.contains(KEY_RENDERER_GONE)) {
                prefs.edit().putString(KEY_RENDERER_GONE,
                        "{\\"didCrash\\":false,\\"at\\":" + now + ",\\"count\\":1,\\"reason\\":\\"trimMemory\\"}").apply();
            }
        } else if (level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) {
            // 前景でメモリ逼迫。レンダラが生きているうちにチェックポイントを残し、
            // Web 側へも通知する（将来のキャッシュ解放用。現状ハンドラは無くてもよい）。
            // UI_HIDDEN / BACKGROUND 等の通常のバックグラウンド遷移では書かない
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                        "try{localStorage.setItem('shutoko.loadingCheckpoint',"
                        + "JSON.stringify({stage:'trimMemory',percent:100,label:'メモリ不足のため省メモリ再起動'}));"
                        + "window.dispatchEvent(new CustomEvent('shutoko:trimMemory'));}catch(e){}",
                        null);
            }
        }
    }
`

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
    const hasAutofill = before.includes('enableAutofill')
    const hasRecovery = before.includes('installRendererRecovery')
    if (hasAutofill && hasRecovery) {
      console.log('[patch-android] MainActivity.java: すでにフルスクリーン＋オートフィル＋レンダラ復帰対応です')
    } else {
      // 旧パッチ適用済みの形。足りない分だけを足す（オートフィル有効化と
      // レンダラ異常終了・メモリ逼迫からの省メモリ復帰）
      let after = before
      const added = []
      if (!hasAutofill) {
        // onCreate の hideSystemBars(); の次に呼び出しを足し、
        // hideSystemBars メソッドの前に enableAutofill メソッドを足す
        after = after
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
        if (after.includes('enableAutofill();')) added.push('オートフィル有効化')
      }
      if (!hasRecovery) {
        // import は BridgeActivity の import の前に、呼び出しは enableAutofill(); の
        // 次（無ければ hideSystemBars(); の次）に、メソッド群はクラスの末尾に足す
        after = after
          .replace(
            /(import com\.getcapacitor\.BridgeActivity;)/,
            `${RECOVERY_IMPORTS}$1`,
          )
          .replace(
            /(\n(\s*)(?:enableAutofill|hideSystemBars)\(\);)/,
            `$1\n$2installRendererRecovery();`,
          )
          .replace(/\n\}\s*$/, `${RECOVERY_METHODS}}\n`)
        if (after.includes('installRendererRecovery();') && after.includes('onRenderProcessGone')) {
          added.push('レンダラ異常終了・メモリ逼迫からの省メモリ復帰')
        }
      }
      if (after !== before && added.length) {
        writeFileSync(mainActivityPath, after)
        console.log(`[patch-android] MainActivity.java: ${added.join('と')}を追加しました`)
      } else {
        console.warn('[patch-android] MainActivity.java へ不足分を足せませんでした。手作業で入れてください')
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
${edgeToEdge ? '\nimport androidx.activity.EdgeToEdge;\n' : ''}${RECOVERY_IMPORTS}import com.getcapacitor.BridgeActivity;

// 画面向きは固定しない（プレイだけ横向きを促す）。ここではステータスバーと
// ナビゲーションバーを隠してフルスクリーンにする（端からスワイプで一時表示）。
// apps/client/scripts/patch-android.mjs が生成した内容。
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);${edgeToEdge ? '\n        EdgeToEdge.enable(this);' : ''}
        hideSystemBars();
        enableAutofill();
        installRendererRecovery();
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
${RECOVERY_METHODS}}
`
    writeFileSync(mainActivityPath, after)
    console.log('[patch-android] MainActivity.java: フルスクリーン（没入モード）＋レンダラ復帰対応にしました')
  } else {
    console.warn(
      '[patch-android] MainActivity.java が手作業で書き換えられているため上書きしません。' +
        'README の「Android 版」の手順でフルスクリーン化とレンダラ復帰対応を入れてください',
    )
  }
}

// ---- 6. App Links（https://kei.enoki.xyz および旧 https://shutoko.enoki.xyz をアプリで開く）とログイン情報共有 ----
{
  // assetlinks / ログイン情報共有は旧ホスト基準のまま（アプリ内オリジン据え置き）。
  // App Links の intent-filter には正式URL kei.enoki.xyz も並べ、両方でアプリが開くようにする
  const HOST = 'shutoko.enoki.xyz'
  const HOSTS = ['kei.enoki.xyz', HOST]
  let after = readFileSync(manifestPath, 'utf8')
  const before = after

  // MainActivity の intent-filter（autoVerify）。Android がサイト側の
  // /.well-known/assetlinks.json を検証し、合えばリンクを直接アプリで開く
  if (!HOSTS.every((h) => after.includes(`android:host="${h}"`))) {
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
${HOSTS.map((h) => `<data android:scheme="https" android:host="${h}" />`).join('\n                ')}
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


// ---- 8. アプリ名（ランチャー／タスク表示名）を Kei Drive に固定する ----
{
  // 正本は capacitor.config.ts の appName。cap add 時点の旧名が既存 android/ の
  // strings.xml / AndroidManifest.xml に残り、cap sync では更新されないため、
  // strings.xml の app_name / title_activity_main と manifest の android:label を
  // 毎回ここで揃える（冪等）
  const APP_NAME = 'Kei Drive'
  const valuesDir = join(mainDir, 'res', 'values')
  const stringsPath = join(valuesDir, 'strings.xml')
  mkdirSync(valuesDir, { recursive: true })
  let strings = existsSync(stringsPath)
    ? readFileSync(stringsPath, 'utf8')
    : '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n'
  const stringsBefore = strings
  for (const key of ['app_name', 'title_activity_main']) {
    const entry = `    <string name="${key}">${APP_NAME}</string>\n`
    const re = new RegExp(`[ \\t]*<string name="${key}"[^>]*>[\\s\\S]*?</string>\\n?`)
    if (re.test(strings)) {
      strings = strings.replace(re, entry)
    } else if (strings.includes('</resources>')) {
      strings = strings.replace(/<\/resources>/, `${entry}</resources>`)
    } else {
      console.warn(`[patch-android] strings.xml に </resources> が見つかりません。${key} は手作業で入れてください`)
    }
  }
  if (strings !== stringsBefore) {
    writeFileSync(stringsPath, strings)
    console.log(`[patch-android] strings.xml: app_name / title_activity_main を「${APP_NAME}」にしました`)
  } else {
    console.log(`[patch-android] strings.xml: アプリ名は「${APP_NAME}」です`)
  }

  // AndroidManifest.xml: <application> と MainActivity の android:label を
  // @string/app_name に寄せる（直書きの旧名が残っていても strings 側で一元化する）
  let manifest = readFileSync(manifestPath, 'utf8')
  const manifestBefore = manifest
  const setLabel = (tag) =>
    /android:label="[^"]*"/.test(tag)
      ? tag.replace(/android:label="[^"]*"/, 'android:label="@string/app_name"')
      : tag.replace(/^(<\w+)/, '$1\n        android:label="@string/app_name"')
  const appTag = manifest.match(/<application\b[^>]*>/s)
  if (appTag) manifest = manifest.replace(appTag[0], setLabel(appTag[0]))
  const activityTag = manifest.match(/<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s)
  if (activityTag) manifest = manifest.replace(activityTag[0], setLabel(activityTag[0]))
  if (manifest !== manifestBefore) {
    writeFileSync(manifestPath, manifest)
    console.log('[patch-android] AndroidManifest.xml: android:label を @string/app_name に揃えました')
  } else {
    console.log('[patch-android] AndroidManifest.xml: android:label は @string/app_name です')
  }
}
