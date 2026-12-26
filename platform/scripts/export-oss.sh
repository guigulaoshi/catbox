#!/usr/bin/env bash
# 导出干净的开源版目录（只含 Git 跟踪的文件，不含私库历史、.catbox/、.local/、node_modules/ 和本机文件）：
#   scripts/export-oss.sh <目标根目录>                  按全部 oss.json 清单各导一个仓库到 <目标根目录>/<repo>/
#   scripts/export-oss.sh <repo 名> <导出目录>           只导一个清单（scripts/export-oss.sh --list 看全部）
#   scripts/export-oss.sh --skill <技能名> <导出目录>   导出单个技能（skills/<技能名>/）；目录里有不是上次导出的东西就停下
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd -P)"

exec node "$here/bin/export-oss.mjs" "$@"
