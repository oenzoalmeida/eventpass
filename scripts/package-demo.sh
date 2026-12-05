#!/usr/bin/env bash
# Gera syncflow-demo.zip: aplicação compilada e dependências de produção, pronta para
# rodar com `node apps/api/dist/server.js` (por exemplo no Azure App Service com
# WEBSITE_RUN_FROM_PACKAGE). Requer node, npm e zip. Uso: scripts/package-demo.sh [saida.zip]
set -euo pipefail
OUT="$(realpath -m "${1:-syncflow-demo.zip}")"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cd "$ROOT"
npm ci
npm run build
mkdir -p "$STAGE/apps/api" "$STAGE/apps/web" "$STAGE/packages/shared"
cp package.json package-lock.json "$STAGE/"
cp apps/api/package.json "$STAGE/apps/api/"
cp -r apps/api/dist apps/api/migrations "$STAGE/apps/api/"
cp apps/web/package.json "$STAGE/apps/web/"
cp -r apps/web/dist "$STAGE/apps/web/"
cp packages/shared/package.json "$STAGE/packages/shared/"
cp -r packages/shared/dist "$STAGE/packages/shared/"
cd "$STAGE"
npm ci --omit=dev --ignore-scripts
# Pacote de workspace como cópia real (links simbólicos não sobrevivem a todos os formatos de pacote).
rm -rf node_modules/@syncflow/shared
mkdir -p node_modules/@syncflow
cp -r packages/shared node_modules/@syncflow/shared
rm -f "$OUT"
zip -qr "$OUT" .
echo "gerado: $OUT ($(du -h "$OUT" | cut -f1))"
