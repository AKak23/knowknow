#!/bin/zsh
cd "${0:A:h}" || exit 1
exec python3 -B run.py --experience --port 8778 --open
