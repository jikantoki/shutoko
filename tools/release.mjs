#!/usr/bin/env node
// 実行ファイル成果物（Windowsインストーラー / Android APK・AAB）を
// GitHub Releases へ一発で上げるスクリプト。
//
//   npm run release              # 成果物を探してリリースを作成／更新
//   npm run release -- --dry-run # 探すだけ（アップロードしない）
//   npm run release -- --draft   # 下書きとして作る（既存リリースには効かない）
//   npm run release -- --yes     # 確認プロンプトを省略する
//   npm run release -- --help    # 使い方を表示する
//
// 成果物は100MBを超えるため通常の git push では上げられない
// （GitHubのファイルサイズ制限）。リポジトリには入れず、
// GitHub Releases の添付ファイルとして配布するのが正本。
// 前提: GitHub CLI (gh) が入っていて `gh auth login` 済みであること。
// Windows で winget 直後など gh が PATH に無い場合も、既知の
// インストール先（C:\Program Files\GitHub CLI\gh.exe 等）を探す。
// 実行フォルダは問わない（このファイルの場所からリポジトリを特定する）。

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function usage() {
  console.log(
    [
      '使い方（リポジトリのルートで）:',
      '  npm run release              成果物を探して GitHub Releases へ上げる',
      '  npm run release -- --dry-run 探すだけ（何が上がるか確認。アップロードしない）',
      '  npm run release -- --draft   新規作成時に下書きにする',
      '  npm run release -- --yes     確認プロンプトを省略する',
      '  npm run release -- --tag=v0.2.0  タグを上書きする（既定は v<version>）',
      '',
      '前提: 成果物がビルド済みで、GitHub CLI (gh) が入り gh auth login 済みであること。',
      '見つからない成果物は警告してあるものだけ上げ、全部無ければエラーで止まります。',
    ].join('\n'),
  );
}
if (args.includes('--help') || args.includes('-h')) {
  usage();
  process.exit(0);
}
const known = (a) =>
  a === '--dry-run' || a === '--draft' || a === '--yes' || a.startsWith('--tag=');
const unknown = args.filter((a) => !known(a));
if (unknown.length > 0) {
  console.error(`[release] エラー: 知らないオプションです: ${unknown.join(' ')}`);
  usage();
  process.exit(1);
}
const dryRun = args.includes('--dry-run');
const draft = args.includes('--draft');
const yes = args.includes('--yes');
const tagArg = args.find((a) => a.startsWith('--tag='))?.slice('--tag='.length);
if (tagArg !== undefined && !/^[\w][\w.-]*$/.test(tagArg)) {
  console.error(`[release] エラー: タグの形式が不正です: ${tagArg}`);
  process.exit(1);
}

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
function gitOut(gitArgs) {
  const r = spawnSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
// クライアント／共有コードの最終コミット時刻。これより古い成果物は、
// 最新ソースを取り込む前にビルドした古いものかもしれないので警告する。
// （tools/ や docs/ だけの更新で誤警告しないよう対象を絞る）
const headCommitTime =
  Number(
    gitOut(['log', '-1', '--format=%ct', 'HEAD', '--', 'apps/client', 'packages/shared']),
  ) || null;
function fmtTime(date) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ` +
    `${p(date.getHours())}:${p(date.getMinutes())}`
  );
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
      // バージョン違いでも Setup exe があれば拾う（警告は後で出す）。
      // 複数ある場合は一番新しいものを優先する
      ...(() => {
        const dir = join(ROOT, 'apps/client/release');
        if (!existsSync(dir)) return [];
        return readdirSync(dir)
          .filter((n) => /Setup.*\.exe$/i.test(n))
          .map((n) => join(dir, n))
          .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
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
    const st = statSync(w.path);
    const size = st.size;
    artifacts.push({ ...w, size, mtime: st.mtime });
    log(
      `見つかりました: ${w.label} ${relative(ROOT, w.path)}` +
        `（${mb(size)}、更新 ${fmtTime(st.mtime)}）`,
    );
    if (headCommitTime && st.mtimeMs < headCommitTime * 1000) {
      warn(
        `${basename(w.path)} はクライアント／共有コードの最終コミットより古いファイルです。` +
          '最新ソースを取り込む前にビルドした古い成果物の可能性があります' +
          '（作り直す場合は先にビルドし直してください）',
      );
    }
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
// winget で入れた直後は開いている PowerShell の PATH に gh が無く、
// 「gh が見つかりません」で止まることがある（2026-12-15 に実際に発生）。
// PATH に無ければ既知のインストール先も探し、見つかればフルパスで使う。
function ghCandidates() {
  const list = [];
  if (process.env.GH_PATH) list.push(process.env.GH_PATH);
  list.push('gh');
  if (process.platform === 'win32') {
    const env = process.env;
    for (const base of [
      env.ProgramFiles,
      env['ProgramFiles(x86)'],
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'),
    ]) {
      if (base) list.push(join(base, 'GitHub CLI', 'gh.exe'));
    }
    if (env.USERPROFILE) {
      list.push(join(env.USERPROFILE, 'scoop', 'shims', 'gh.exe'));
    }
    list.push('C:\\ProgramData\\chocolatey\\bin\\gh.exe');
  }
  return list;
}
let ghCmd = null;
for (const cand of ghCandidates()) {
  if (cand !== 'gh' && !existsSync(cand)) continue;
  const r = spawnSync(cand, ['--version'], { cwd: ROOT, encoding: 'utf8' });
  if (!r.error && r.status === 0) {
    ghCmd = cand;
    log(r.stdout.split('\n')[0].trim());
    if (cand !== 'gh') {
      log(
        `gh は PATH に無いため ${cand} を使います` +
          '（PowerShell を開き直すと PATH が反映されます）',
      );
    }
    break;
  }
}
function runGh(ghArgs, { capture = false } = {}) {
  return spawnSync(ghCmd, ghArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    // Windowsでも gh.exe をそのまま起動できるよう shell は使わない
    // （パスに空白があっても引数配列なら安全）
  });
}
const ghLoginHint =
  ghCmd && ghCmd !== 'gh'
    ? `& "${ghCmd}" auth login`
    : 'gh auth login';

if (!ghCmd) {
  const msg =
    'GitHub CLI (gh) が見つかりません。Windows なら ' +
    '`winget install --id GitHub.cli -e` で入れて PowerShell を開き直し、' +
    '`gh auth login` でログインしてから再実行してください' +
    '（https://cli.github.com/）';
  if (dryRun) {
    warn(msg);
    log('dry-run のためここで終了します（成果物の確認はできています）');
    process.exit(0);
  }
  fail(msg);
}

{
  // dry-run は成果物の確認だけなので、ログイン状態には依存させない
  const auth = runGh(['auth', 'status'], { capture: true });
  if (auth.status !== 0) {
    const msg = `gh が未ログインです。本実行の前に \`${ghLoginHint}\` が必要です`;
    if (dryRun) {
      warn(msg);
      log('dry-run のためここで終了します');
      process.exit(0);
    }
    fail(msg);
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

// 既存リリースの資産上書きは取り消せないため、対話端末では1回確認する
// （--yes で省略。非対話実行では従来どおりそのまま進む）
if (!yes && process.stdin.isTTY && process.stdout.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    `[release] ${repo} の ${tag} へ ${artifacts.length} ファイルを` +
      `${existing.status === 0 ? '上書きアップロード' : 'アップロード'}します。よろしいですか？ [y/N] `,
  );
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    log('中止しました（何もアップロードしていません）');
    process.exit(0);
  }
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
