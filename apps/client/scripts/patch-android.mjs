/**
 * Android（Capacitor）アプリを「横向き固定＋フルスクリーン」にするためのパッチ。
 *
 * android/ フォルダは `npx cap add android` で生成されるものでリポジトリには入っていないため、
 * `npm run android:sync` の最後にこのスクリプトで生成物へ以下を当てる（何度実行しても同じ結果になる）。
 *
 * 1. AndroidManifest.xml の MainActivity に android:screenOrientation="sensorLandscape"
 *    （左右どちらの横向きでもよい固定）
 * 2. MainActivity.java に、ステータスバーとナビゲーションバーを隠す処理
 *    （端からスワイプすると一時的に出る没入モード）
 *
 * MainActivity.java が生成直後の空の形でない（手で書き換えている）場合は上書きせず、
 * 警告だけ出して終わる。その場合は README の「Android 版」の手順で手作業で入れること。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const mainDir = join(clientDir, 'android', 'app', 'src', 'main')
const manifestPath = join(mainDir, 'AndroidManifest.xml')

if (!existsSync(manifestPath)) {
  console.log('[patch-android] android/ がまだ無いため何もしません（先に npx cap add android）')
  process.exit(0)
}

// ---- 1. AndroidManifest.xml: 横向き固定 ----
{
  const before = readFileSync(manifestPath, 'utf8')
  // MainActivity の <activity ...> タグ（複数行にまたがることがある）を探す
  const activityRe = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s
  const m = before.match(activityRe)
  if (!m) {
    console.warn('[patch-android] AndroidManifest.xml に .MainActivity が見つかりません。横向き固定は手作業で入れてください')
  } else {
    let tag = m[0]
    if (/android:screenOrientation="[^"]*"/.test(tag)) {
      tag = tag.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="sensorLandscape"')
    } else {
      tag = tag.replace(/<activity\b/, '<activity\n            android:screenOrientation="sensorLandscape"')
    }
    const after = before.replace(m[0], tag)
    if (after !== before) {
      writeFileSync(manifestPath, after)
      console.log('[patch-android] AndroidManifest.xml: MainActivity を横向き固定（sensorLandscape）にしました')
    } else {
      console.log('[patch-android] AndroidManifest.xml: すでに横向き固定です')
    }
  }
}

// ---- 2. MainActivity.java: フルスクリーン（没入モード） ----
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
  if (before.includes('hideSystemBars')) {
    console.log('[patch-android] MainActivity.java: すでにフルスクリーン対応です')
  } else if (/public class MainActivity extends BridgeActivity \{\s*\}/.test(before)) {
    // 生成直後の空の MainActivity だけを置き換える（package 行はそのまま使う）
    const pkg = before.match(/^package\s+[\w.]+;/m)?.[0] ?? ''
    const after = `${pkg}

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

import com.getcapacitor.BridgeActivity;

// 横向き固定は AndroidManifest.xml 側。ここではステータスバーと
// ナビゲーションバーを隠してフルスクリーンにする（端からスワイプで一時表示）。
// apps/client/scripts/patch-android.mjs が生成した内容。
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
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
