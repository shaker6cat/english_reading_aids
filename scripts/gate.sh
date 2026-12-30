#!/usr/bin/env bash
# scripts/gate.sh — english_reading 门禁脚本
#
# 用法：
#   ./scripts/gate.sh fast                  T0：typecheck + 试构建（不碰部署目录）
#   ./scripts/gate.sh fast --stage S1       额外做该阶段关键符号校验
#   ./scripts/gate.sh full                  T0 + T1 全量离线断言
#   ./scripts/gate.sh deploy                备份 → 真构建部署 → 产物校验（需 fast 已通过）
#   ./scripts/gate.sh t1 T1-chunk F3       只跑指定 T1 用例
#
# 设计原则：
#   1) 验证与部署分离：fast/full 只做试构建（temp/gate/），绝不覆盖 .obsidian/plugins 下的线上产物
#   2) 每次运行落证据：temp/gate/<mode>-<timestamp>.log
#   3) 任一环节失败立即 exit 1，不吞错误

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# ── Node 运行时约束 ──
# 测试与构建约定使用 Homebrew 的 node（/opt/homebrew/bin/node）。
# 系统 node 可能版本过低（ESM / JSON / AbortSignal.timeout 行为差异），故显式前置并校验来源，
# 避免「换台机器就静默走旧 node」导致门禁结论不可比。
if [ -d /opt/homebrew/bin ]; then
  PATH="/opt/homebrew/bin:$PATH"
  export PATH
fi
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  printf '\033[31m未找到 node（期望 /opt/homebrew/bin/node）\033[0m\n'
  exit 2
fi
NODE_VER="$("$NODE_BIN" -v 2>/dev/null || echo '?')"

PLUGIN_DIR="/Users/diessen/Documents/fire_service_certification_exam/.obsidian/plugins/english-reading"
GATE_DIR="$ROOT/temp/gate"
TS="$(date +%Y%m%d-%H%M%S)"
MODE="${1:-fast}"
shift || true

STAGE=""
RUN_ARGS=()
for a in "$@"; do
  case "$a" in
    --stage) STAGE="__NEXT__" ;;
    *) if [ "$STAGE" = "__NEXT__" ]; then STAGE="$a"; else RUN_ARGS+=("$a"); fi ;;
  esac
done

mkdir -p "$GATE_DIR"
LOG="$GATE_DIR/${MODE}${STAGE:+-$STAGE}-$TS.log"

c_ok()   { printf '\033[32m%s\033[0m\n' "$1"; }
c_bad()  { printf '\033[31m%s\033[0m\n' "$1"; }
c_info() { printf '\033[36m%s\033[0m\n' "$1"; }

FAILED=0
step() { c_info "▶ $1"; }
ok()   { c_ok   "  ✓ $1"; }
bad()  { c_bad  "  ✗ $1"; FAILED=1; }

# ─────────────────────────────── T0 ───────────────────────────────
run_t0() {
  step "T0-1 typecheck (tsc --noEmit)"
  if npm run --silent typecheck 2>&1 | tee -a "$LOG"; then ok "typecheck 通过"; else bad "typecheck 失败"; return; fi

  step "T0-2 试构建（输出到 temp/gate，不触碰线上产物）"
  local out="$GATE_DIR/main.dry.js"
  rm -f "$out"
  if ./node_modules/.bin/esbuild src/main.ts \
      --bundle --format=cjs --platform=browser --target=es2018 \
      --minify --tree-shaking=true \
      --external:obsidian --external:electron \
      --external:@codemirror/* --external:@lezer/* \
      '--define:process.env.NODE_ENV="production"' \
      --outfile="$out" --log-level=warning 2>&1 | tee -a "$LOG"; then
    local size
    size=$([ -f "$out" ] && wc -c < "$out" | tr -d ' ' || echo 0)
    if [ "$size" -gt 50000 ]; then ok "试构建成功，产物 $size 字节"; else bad "试构建产物异常（$size 字节，疑似空包）"; fi
  else
    bad "试构建失败"
    return
  fi

  step "T0-3 产物合法性（external 未被打进 bundle）"
  if ! grep -q 'require("obsidian")' "$out" 2>/dev/null; then
    bad 'obsidian 未被声明为 external（产物中无 require("obsidian")）'
  else
    ok "external 边界正常"
  fi
  if grep -q 'class EditorView' "$out" 2>/dev/null; then
    bad "疑似把 CodeMirror 打进 bundle（违反 C4/P9）"
  else
    ok "未打包 CodeMirror 副本"
  fi

  if [ -n "$STAGE" ]; then
    step "T0-4 阶段符号校验 (--stage $STAGE)"
    if node scripts/check-symbols.mjs "$STAGE" 2>&1 | tee -a "$LOG"; then ok "符号校验通过"; else bad "符号校验失败（$STAGE 期望的代码形态未达成）"; fi
  fi
}

# ─────────────────────────────── T1 ───────────────────────────────
run_t1() {
  step "T1-0 构建测试 bundle（从 src/ 现场构建，产物不入库）"
  local build_log="$GATE_DIR/build-bundles.log"
  node test/build-bundles.mjs >"$build_log" 2>&1
  local rc=$?
  cat "$build_log" >>"$LOG"
  if [ "$rc" -eq 0 ]; then
    ok "bundle 构建完成（$(grep -c '^\[build\]' "$build_log") 个产物）"
  else
    bad "bundle 构建失败"
    tail -20 "$build_log" | sed 's/^/    /'
    return
  fi

  step "T1 离线断言（test/run.mjs ${RUN_ARGS[*]:-全部}）｜node $NODE_VER @ $NODE_BIN"
  # 兼容 bash 3.2（macOS 自带）：空数组不能用 "${arr[@]:-}"，会塞入空字符串参数
  # 退出码承载三重门禁结论：断言数冻结 / 真实服务三态 / 已知缺陷双向记账（详见 test/run.mjs 头注释）。
  # 注意 pipeline 需 pipefail（脚本已 set -o pipefail），否则 tee 会吞掉失败码。
  if node test/run.mjs ${RUN_ARGS[@]+"${RUN_ARGS[@]}"} 2>&1 | tee -a "$LOG"; then
    ok "T1 全绿（断言数冻结 + 服务三态 + 缺陷记账均通过）"
  else
    bad "T1 门禁不通过（失败用例 / 断言数漂移 / 服务跳过未授权 / 缺陷记账不符）"
  fi
}

# ────────────────────────────── deploy ──────────────────────────────
run_deploy() {
  step "DEPLOY-1 前置：fast 必须通过"
  run_t0
  if [ "$FAILED" -ne 0 ]; then bad "门禁未通过，拒绝部署"; return; fi

  step "DEPLOY-2 备份线上产物"
  local bak="$ROOT/temp/backup_deploy_$TS"
  mkdir -p "$bak"
  cp "$PLUGIN_DIR/main.js"     "$bak/main.js"     2>/dev/null && ok "已备份 main.js"      || bad "main.js 备份失败"
  cp "$PLUGIN_DIR/styles.css"  "$bak/styles.css"  2>/dev/null && ok "已备份 styles.css"   || bad "styles.css 备份失败"
  cp "$PLUGIN_DIR/manifest.json" "$bak/manifest.json" 2>/dev/null && ok "已备份 manifest.json" || bad "manifest.json 备份失败"
  echo "  备份目录: $bak"

  step "DEPLOY-3 真构建并同步部署（npm run build）"
  if npm run --silent build 2>&1 | tee -a "$LOG"; then ok "构建部署完成"; else bad "构建部署失败"; return; fi

  step "DEPLOY-4 部署产物校验"
  local size
  size=$([ -f "$PLUGIN_DIR/main.js" ] && wc -c < "$PLUGIN_DIR/main.js" | tr -d ' ' || echo 0)
  [ "$size" -gt 50000 ] && ok "线上 main.js $size 字节" || bad "线上 main.js 异常（$size 字节）"
  for f in styles.css manifest.json data.json; do
    [ -f "$PLUGIN_DIR/$f" ] && ok "存在 $f" || { [ "$f" = "data.json" ] || bad "缺失 $f"; }
  done
  echo "  回滚命令: cp '$bak/main.js' '$PLUGIN_DIR/main.js'"
}

case "$MODE" in
  fast)   run_t0 ;;
  full)   run_t0; [ "$FAILED" -eq 0 ] && run_t1 || bad "T0 未通过，跳过 T1" ;;
  t1)     run_t1 ;;
  deploy) run_deploy ;;
  *)      c_bad "未知模式: $MODE（可选 fast / full / t1 / deploy）"; exit 2 ;;
esac

echo
if [ "$FAILED" -eq 0 ]; then
  c_ok "GATE ${MODE}${STAGE:+ [stage=$STAGE]} PASS"
else
  c_bad "GATE ${MODE}${STAGE:+ [stage=$STAGE]} FAIL"
fi
echo "日志: $LOG"
exit "$FAILED"
