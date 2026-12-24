/** 置き場所の定義。生成物は work/（.gitignore 済み）の下だけに書く */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const R3_DIR = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = join(R3_DIR, '..', '..', '..')
export const DATA_DIR = join(REPO_ROOT, 'apps', 'client', 'public', 'data')
export const WORK_DIR = join(REPO_ROOT, 'work', 'qa')
export const RESULTS_DIR = join(WORK_DIR, 'results')
export const CACHE_DIR = join(WORK_DIR, 'cache')
export const BASELINE_DIR = join(WORK_DIR, 'baselines')
