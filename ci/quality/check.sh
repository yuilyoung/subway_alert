#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
export LC_ALL=C.UTF-8
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
[[ "$(javac -version)" == "javac 17."* ]] || { echo 'JDK 17 is required' >&2; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,12) else "Python 3.12+ is required")'
bash -n ci/quality/install.sh
bash -n ci/quality/check.sh
exec python3 -B -u ci/quality/check.py
