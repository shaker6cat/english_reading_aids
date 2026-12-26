/**
 * esbuild 构建配置 — SPEC v3 §1.4 (P2/P5/P8/P9) + §2 (C4)
 *
 * 硬约束（改动前先读 SPEC，不得绕过）：
 *  - P2: 产物仅 main.js / manifest.json / styles.css，落在 plugin_install_dir
 *  - P5: 产物同步由本脚本完成（直接 outfile 到安装目录 + 拷贝 manifest/styles），不得依赖手工复制
 *  - P8: 调试产物、日志写 dev_root/temp，不得污染 vault 正文
 *  - P9/C4: external 必含 obsidian 与 @codemirror/*、@lezer/*，禁止打包自带副本（双 CM6 实例会崩）
 */

import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/* ---------------------------------------------------------------------------
 * 路径常量 —— SPEC §1.4 规定为绝对路径，MUST NOT 自行更改
 * ------------------------------------------------------------------------- */
const DEV_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_INSTALL_DIR =
  '/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading';
const TEMP_DIR = path.join(DEV_ROOT, 'temp');

const ENTRY_POINT = path.join(DEV_ROOT, 'src', 'main.ts');
const OUT_FILE = path.join(PLUGIN_INSTALL_DIR, 'main.js');

/* 需要同步到安装目录的静态产物（P2 三件套中的另外两个） */
const STATIC_ASSETS = ['manifest.json', 'styles.css'];

const isWatch = process.argv.includes('--watch');

/* ---------------------------------------------------------------------------
 * 静态资源同步（P5）
 * ------------------------------------------------------------------------- */
function syncStaticAssets() {
  for (const asset of STATIC_ASSETS) {
    const from = path.join(DEV_ROOT, asset);
    const to = path.join(PLUGIN_INSTALL_DIR, asset);
    if (!fs.existsSync(from)) {
      console.warn(`[build] 跳过缺失的静态资源: ${asset}`);
      continue;
    }
    fs.copyFileSync(from, to);
    console.log(`[build] 已同步 ${asset} -> ${PLUGIN_INSTALL_DIR}`);
  }
}

function ensureInstallDir() {
  fs.mkdirSync(PLUGIN_INSTALL_DIR, { recursive: true });
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

/* ---------------------------------------------------------------------------
 * 构建选项
 * ------------------------------------------------------------------------- */
/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: [ENTRY_POINT],
  outfile: OUT_FILE,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2018',
  logLevel: 'info',
  treeShaking: true,
  /* C4 / P9：这三类一律 external，不得打进 bundle */
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
  /* watch 时用内联 sourcemap，避免在安装目录产生 .map 垃圾文件（P2/P8） */
  sourcemap: isWatch ? 'inline' : false,
  minify: !isWatch,
  define: {
    'process.env.NODE_ENV': isWatch ? '"development"' : '"production"',
  },
};

/* ---------------------------------------------------------------------------
 * 执行
 * ------------------------------------------------------------------------- */
ensureInstallDir();

if (isWatch) {
  const ctx = await esbuild.context({
    ...buildOptions,
    plugins: [
      {
        name: 'sync-static-assets',
        setup(build) {
          build.onEnd((result) => {
            if (result.errors.length === 0) syncStaticAssets();
          });
        },
      },
    ],
  });
  await ctx.watch();
  console.log('[build] watch 模式已启动，改动后请在 Obsidian 内关闭再启用插件（P10）');
} else {
  await esbuild.build(buildOptions);
  syncStaticAssets();
  console.log('[build] 构建完成');
}
