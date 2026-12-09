# 用法: source scripts/env.sh
# 把项目自带的 Node.js 工具链（.toolchain/node）放到 PATH 最前面。
_jp_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
if [ -x "$_jp_root/.toolchain/node/bin/node" ]; then
  export PATH="$_jp_root/.toolchain/node/bin:$PATH"
fi
unset _jp_root
