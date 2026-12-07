#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "[BydloBot2] РЎРєР°С‡РёРІР°СЋ РѕР±РЅРѕРІР»РµРЅРёСЏ РёР· Git..."
git pull --ff-only

echo "[BydloBot2] РџРµСЂРµСЃРѕР±РёСЂР°СЋ Рё РїРµСЂРµР·Р°РїСѓСЃРєР°СЋ Docker-РєРѕРЅС‚РµР№РЅРµСЂ..."
docker compose up -d --build

echo "[BydloBot2] Р“РѕС‚РѕРІРѕ! РџРѕСЃР»РµРґРЅРёРµ Р»РѕРіРё:"
docker compose logs --tail=20
