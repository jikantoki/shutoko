#!/usr/bin/env node
// 実行ファイル成果物（Windowsインストーラー / Android APK・AAB）を
// GitHub Releases へ一発で上げるスクリプト。
//
//   npm run release              # 成果物を探してリリースを作成／更新
//   npm run release -- --dry-run # 探すだけ（アップロードしない）
//   npm run release -- --draft   # 下書きとして作る（既存リリースには効かない）
//
// 成果物は100MBを超えるため通常の git push では上げられない
// （GitHubのファイルサイズ制限）。リポジトリには入れず、
// GitHub Releases の添付ファイルとして配布するのが正本。
// 前提: GitHub CLI (gh) が入っていて `gh auth login` 済みであること。

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const draft = args.includes('--draft');
const tagArg = args.find((a) => a.startsWith('--tag='))?.slice('--tag='.length);

function log(msg) {
  console.log(`[release] ${msg}`);
}
function warn(msg) {
  console.warn(`[release] 警告: ${msg}`);
}
function fail(msg) {
  console.error(`[release] エラー: ${msg}`);
  process.exit(1);
}
function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---- バージョンとタグ -------------------------------------------------------
const clientPkg = JSON.parse(
  readFileSync(join(ROOT, 'apps/client/package.json'), 'utf8'),
);
const version = clientPkg.version;
if (!version) fail('apps/client/package.json に version がありません');
const tag = tagArg ?? `v${version}`;
log(`バージョン ${version} / タグ ${tag}${dryRun ? '（dry-run: アップロードしません）' : ''}`);

// ---- 成果物を探す -----------------------------------------------------------
// 候補を優先順に並べ、最初に見つかった実在ファイルを使う。
// Android Studio の生成場所が版で揺れるため、outputs 配下は再帰でも探す。
function findUnder(dir, fileName, depth = 0) {
  if (depth > 6 || !existsSync(dir)) return null;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === fileName) return p;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const hit = findUnder(join(dir, e.name), fileName, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function firstExisting(candidates) {
  for (const c of candidates) {
    if (c && existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

const androidOutputs = join(
  ROOT,
  'apps/client/android/app/build/outputs',
);
const wanted = [
  {
    label: 'Windowsインストーラー',
    path: firstExisting([
      join(ROOT, `apps/client/release/Shutoko Drive Setup ${version}.exe`),
      // バージョン違いでも Setup exe が1つだけあれば拾う（警告は後で出す）
      ...(() => {
        const dir = join(ROOT, 'apps/client/release');
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
          .filter((n) => /Setup.*\.exe$/i.test(n))
          .map((n) => join(dir, n));
      })(),
      join(ROOT, `Shutoko Drive Setup ${version}.exe`),
    ]),
    hint: 'npm run electron:build で作れます',
  },
  {
    label: 'Android APK',
    path: firstExisting([
      join(androidOutputs, 'apk/release/app-release.apk'),
      findUnder(androidOutputs, 'app-release.apk'),
      join(ROOT, 'app-release.apk'),
      join(ROOT, 'apps/client/app-release.apk'),
    ]),
    hint: 'Android Studio の Build → Generate Signed App Bundle / APK で作れます',
  },
  {
    label: 'Android AAB',
    path: firstExisting([
      join(androidOutputs, 'bundle/release/app-release.aab'),
      findUnder(androidOutputs, 'app-release.aab'),
      join(ROOT, 'app-release.aab'),
      join(ROOT, 'apps/client/app-release.aab'),
    ]),
    hint: 'Android Studio の Build → Generate Signed App Bundle / APK で作れます',
  },
];

const artifacts = [];
for (const w of wanted) {
  if (w.path) {
    const size = statSync(w.path).size;
    artifacts.push({ ...w, size });
    log(`見つかりました: ${w.label} ${relative(ROOT, w.path)}（${mb(size)}）`);
    if (w.label === 'Windowsインストーラー' && !basename(w.path).includes(version)) {
      warn(
        `インストーラーのファイル名に現在のバージョン ${version} が入っていません。` +
          '古いビルドの可能性があります（作り直す場合は npm run electron:build）',
      );
    }
    if (size > 2 * 1024 * 1024 * 1024) {
      fail(`${basename(w.path)} は ${mb(size)} で、GitHub Releases の1ファイル上限（2GB）を超えています`);
    }
  } else {
    warn(`${w.label} が見つかりません（${w.hint}）。あるものだけ上げます`);
  }
}
if (artifacts.length === 0) {
  fail(
    '成果物が1つも見つかりません。先に npm run electron:build や ' +
      'Android Studio でのAPK/AAB作成を済ませてください',
  );
}
log(`合計 ${artifacts.length} ファイル / ${mb(artifacts.reduce((s, a) => s + a.size, 0))}`);

// ---- リポジトリと未push確認 -------------------------------------------------
function gitOut(gitArgs) {
  const r = spawnSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
let repo = 'jikantoki/shutoko';
const remote = gitOut(['remote', 'get-url', 'origin']);
const m = remote?.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/);
if (m) repo = `${m[1]}/${m[2]}`;
log(`対象リポジトリ: ${repo}`);

const head = gitOut(['rev-parse', 'HEAD']);
const originMain = gitOut(['rev-parse', 'origin/main']);
if (head && originMain && head !== originMain) {
  warn(
    '手元のHEADが origin/main と違います。リリースのタグはリモート側のコミットに付くため、' +
      'ソースの変更は先に push しておくのがおすすめです' +
      '（成果物自体は .gitignore 済みなのでコミットに入りません）',
  );
}

// ---- gh CLI の確認 ----------------------------------------------------------
function runGh(ghArgs, { capture = false } = {}) {
  return spawnSync('gh', ghArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    // Windowsでも gh.exe をそのまま起動できるよう shell は使わない
    // （パスに空白があっても引数配列なら安全）
  });
}

const ghVersion = runGh(['--version'], { capture: true });
if (ghVersion.error || ghVersion.status !== 0) {
  const msg =
    'GitHub CLI (gh) が見つかりません。https://cli.github.com/ から入れて、' +
    '`gh auth login` でログインしてから再実行してください';
  if (dryRun) {
    warn(msg);
    log('dry-run のためここで終了します（成果物の確認はできています）');
    process.exit(0);
  }
  fail(msg);
}
log(ghVersion.stdout.split('\n')[0].trim());

if (dryRun) {
  // dry-run は成果物の確認だけなので、ログイン状態には依存させない
  const auth = runGh(['auth', 'status'], { capture: true });
  if (auth.status !== 0) {
    warn('gh が未ログインです。本実行の前に `gh auth login` が必要です');
    log('dry-run のためここで終了します');
    process.exit(0);
  }
} else {
  const auth = runGh(['auth', 'status'], { capture: true });
  if (auth.status !== 0) {
    fail('gh が未ログインです。`gh auth login` を実行してから再実行してください');
  }
}

// ---- リリース作成／更新 -----------------------------------------------------
const notes = [
  `Shutoko Drive ${tag}`,
  '',
  ...artifacts.map((a) => `- ${a.label}: ${basename(a.path)}（${mb(a.size)}）`),
  '',
  '- Windows版はインストーラー（Setup.exe）を実行してください。コード署名が無いため SmartScreen の警告が出ることがあります（「詳細情報」→「実行」）',
  '- Android版はAPKを端末へ入れるか、AABをストア提出に使ってください',
  '- ブラウザ版: https://shutoko.enoki.xyz',
].join('\n');

const files = artifacts.map((a) => a.path);
const existing = runGh(['release', 'view', tag, '--repo', repo], { capture: true });

if (dryRun) {
  log(
    existing.status === 0
      ? `既存リリース ${tag} があります。本実行では資産を上書き（--clobber）します`
      : `リリース ${tag} はまだありません。本実行では新規作成します${draft ? '（下書き）' : ''}`,
  );
  log('dry-run のためここで終了します');
  process.exit(0);
}

let result;
if (existing.status === 0) {
  log(`既存リリース ${tag} の資産を上書きします`);
  result = runGh(['release', 'upload', tag, ...files, '--clobber', '--repo', repo]);
} else {
  log(`リリース ${tag} を新規作成します`);
  result = runGh([
    'release', 'create', tag, ...files,
    '--repo', repo,
    '--title', `Shutoko Drive ${tag}`,
    '--notes', notes,
    ...(draft ? ['--draft'] : []),
  ]);
}
if (result.error || result.status !== 0) {
  fail('gh の実行に失敗しました。上の出力を確認してください');
}
log(`完了: https://github.com/${repo}/releases/tag/${tag}`);
