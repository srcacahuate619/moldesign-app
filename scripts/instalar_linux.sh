#!/usr/bin/env bash
# Alias en castellano de scripts/install_linux.sh (mismas opciones: --actualizar = --upgrade, etc.).
exec bash "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/install_linux.sh" "$@"
