#!/usr/bin/env bash
# Local tools only. No app installation and no dependency lifecycle scripts.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
[[ "$(uname -sm)" == 'Linux x86_64' ]] || { echo "Expected Linux x86_64" >&2; exit 1; }
mkdir -p build
scratch="$(mktemp -d "$PWD/build/install.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
npm ci --include=dev --ignore-scripts --no-fund --no-audit --registry=https://registry.npmjs.org
python3 -m pip install --disable-pip-version-check --no-deps --no-compile \
  --index-url https://pypi.org/simple --require-hashes --only-binary=:all: \
  --target "$scratch/wheel" -r requirements.txt
install -m 755 "$scratch/wheel/bin/ruff" build/ruff

curl --fail --silent --show-error --location --retry 2 --max-time 90 \
  --proto '=https' --proto-redir '=https' --output "$scratch/actionlint.tgz" \
  https://github.com/rhysd/actionlint/releases/download/v1.7.9/actionlint_1.7.9_linux_amd64.tar.gz
echo "233b280d05e100837f4af1433c7b40a5dcb306e3aa68fb4f17f8a7f45a7df7b4  $scratch/actionlint.tgz" | sha256sum --check
tar --no-same-owner -xzf "$scratch/actionlint.tgz" -C "$scratch" actionlint
install -m 755 "$scratch/actionlint" build/actionlint
build/actionlint -version
build/ruff --version
node_modules/.bin/eslint --version
node_modules/.bin/tsc --version
