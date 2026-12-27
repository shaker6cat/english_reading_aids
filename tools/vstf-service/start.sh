#!/bin/bash
# VSTF 句法服务启动脚本
# 用法: ./start.sh          （前台运行，Ctrl-C 停止）
#       nohup ./start.sh &  （后台运行）
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="${VSTF_PYTHON:-$HOME/miniconda3/envs/vstf-service/bin/python}"
PORT="${VSTF_PORT:-8765}"
MODEL="${VSTF_SPACY_MODEL:-en_core_web_sm}"

if [ ! -x "$PY" ]; then
  echo "错误：未找到 Python 解释器 $PY" >&2
  echo "请先创建环境：" >&2
  echo "  \$HOME/miniconda3/bin/conda create -n vstf-service python=3.12 -y" >&2
  echo "  \$HOME/miniconda3/envs/vstf-service/bin/pip install spacy fastapi 'uvicorn[standard]'" >&2
  echo "  \$HOME/miniconda3/envs/vstf-service/bin/python -m spacy download $MODEL" >&2
  exit 1
fi

cd "$HERE"
export VSTF_PORT="$PORT"
export VSTF_SPACY_MODEL="$MODEL"
echo "[vstf-service] python=$PY port=$PORT model=$MODEL"
exec "$PY" -m uvicorn server:app --host 127.0.0.1 --port "$PORT" --log-level info
