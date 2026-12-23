#!/usr/bin/env bash
# Prepara o Python do portão de tela em .sancho/venv: Playwright fixado e Chromium.
# Pode executar de novo: o que já está pronto fica como está.
set -euo pipefail

versao='1.62.0'
raiz="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
venv="$raiz/.sancho/venv"
python="$venv/bin/python"

if ! "$python" -m pip --version >/dev/null 2>&1; then
  python3 -m venv --clear "$venv"
fi

instalada="$("$python" -c 'from importlib.metadata import version; print(version("playwright"))' 2>/dev/null || true)"
if [[ "$instalada" != "$versao" ]]; then
  "$python" -m pip install --quiet --disable-pip-version-check "playwright==$versao"
fi

"$python" -m playwright install chromium

"$python" - <<'PY'
from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    navegador = playwright.chromium.launch()
    pagina = navegador.new_page()
    pagina.set_content('<title>pronto</title>')
    assert pagina.title() == 'pronto'
    print(f'Chromium {navegador.version} abre.')
    navegador.close()
PY
