#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "[BydloBot2] Скачиваю обновления из Git..."
git pull --ff-only

echo "[BydloBot2] Пересобираю и перезапускаю Docker-контейнер..."
docker compose up -d --build

echo "[BydloBot2] Готово! Последние логи:"
docker compose logs --tail=20
