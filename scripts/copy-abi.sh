#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p shared/abi
jq '.abi' contracts/out/KnockBond.sol/KnockBond.json > shared/abi/KnockBond.json
echo "wrote shared/abi/KnockBond.json"
