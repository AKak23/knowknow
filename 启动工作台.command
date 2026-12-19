#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
python3 run.py --open
if (( $? != 0 )); then read '?启动失败，按回车关闭。'; fi
