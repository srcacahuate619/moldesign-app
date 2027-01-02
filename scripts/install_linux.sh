#!/usr/bin/env bash
# MolDesign en Linux: instalar o actualizar con un solo comando.
# MolDesign on Linux: install or upgrade with a single command.
#
#   bash scripts/install_linux.sh              # prepara lo que falte, construye el .deb y lo instala
#   bash scripts/install_linux.sh --upgrade    # antes, trae y fusiona los commits de origin/main
#
# Cada opción tiene su nombre en inglés y en castellano (--upgrade = --actualizar); los mensajes
# salen en castellano si LANG/LC_MESSAGES empieza por «es» y en inglés en cualquier otro caso.
# `scripts/instalar_linux.sh` es el mismo programa.
#
# Es idempotente: cada paso comprueba antes de hacer y sólo rehace lo que cambió (runtime de
# Python si cambió el lockfile, `npm ci` si cambió package-lock.json, binarios de terceros si
# faltan o no coinciden con su SHA-256). La cadena de puertas de `npm run tauri:build` corre
# siempre entera: no se salta ni se relaja. Receta y diferencias con Windows: docs/103_PORT_LINUX.md.

set -euo pipefail

RAIZ="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"

# Idioma de los mensajes: castellano con un locale es_*, inglés en cualquier otro caso.
ES=0
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in es*) ES=1 ;; esac
m() { if [ "$ES" = 1 ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }

ayuda() {
  if [ "$ES" = 1 ]; then cat <<'EOF'
MolDesign en Linux: instalar o actualizar con un solo comando.

Uso: bash scripts/install_linux.sh [opciones]

  (sin opciones)                     prepara lo que falte, construye el .deb y lo instala
  --upgrade         | --actualizar   antes, trae y fusiona los commits de origin/main en la rama
                                     `linux` (si la fusión choca, se detiene sin tocar nada)
  --from <ref>      | --origen <ref> de dónde actualizar (por defecto: origin/main)
  --prepare-only    | --solo-preparar deja el árbol listo (sistema, toolchain, runtime, binarios)
                                     sin construir
  --no-install      | --sin-instalar construye el .deb pero no lo instala
  --no-system       | --sin-sistema  no toca paquetes del sistema (no pide contraseña)
  --uninstall       | --desinstalar  desinstala el paquete mol-design (conserva tus datos de ~/MolDesign)
  -h, --help        | --ayuda        esta ayuda

Sólo rehace lo que cambió; la cadena de puertas del build corre siempre entera.
Detalles: docs/103_PORT_LINUX.md
EOF
  else cat <<'EOF'
MolDesign on Linux: install or upgrade with a single command.

Usage: bash scripts/install_linux.sh [options]

  (no options)                       prepare whatever is missing, build the .deb and install it
  --upgrade         | --actualizar   first fetch and merge the new commits from origin/main into
                                     the `linux` branch (stops without changing anything on conflict)
  --from <ref>      | --origen <ref> where to upgrade from (default: origin/main)
  --prepare-only    | --solo-preparar get the tree ready (system, toolchain, runtime, binaries)
                                     without building
  --no-install      | --sin-instalar build the .deb but do not install it
  --no-system       | --sin-sistema  do not touch system packages (no password prompt)
  --uninstall       | --desinstalar  remove the mol-design package (keeps your ~/MolDesign data)
  -h, --help        | --ayuda        this help

Only redoes what changed; the build's gate chain always runs in full.
Details (Spanish): docs/103_PORT_LINUX.md
EOF
  fi
}

ORIGEN="origin/main"
ACTUALIZAR=0
SOLO_PREPARAR=0
INSTALAR=1
SISTEMA=1
DESINSTALAR=0

while [ $# -gt 0 ]; do
  case "$1" in
    --upgrade|--actualizar) ACTUALIZAR=1 ;;
    --from|--origen) ORIGEN="${2:?$(m "$1 necesita una ref (p. ej. origin/main)" "$1 needs a ref (e.g. origin/main)")}"; shift ;;
    --prepare-only|--solo-preparar) SOLO_PREPARAR=1 ;;
    --no-install|--sin-instalar) INSTALAR=0 ;;
    --no-system|--sin-sistema) SISTEMA=0 ;;
    --uninstall|--desinstalar) DESINSTALAR=1 ;;
    -h|--help|--ayuda) ayuda; exit 0 ;;
    *) echo "$(m "opción desconocida: $1 (usa --help)" "unknown option: $1 (see --help)")" >&2; exit 2 ;;
  esac
  shift
done

paso() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
nota() { printf '    %s\n' "$*"; }
falla() { printf '\n\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# `next build` reescribe frontend/next-env.d.ts (un archivo generado que Next vuelve a escribir
# antes de usarlo) en mitad del build. Sin esto, el sello del .deb diría «árbol con cambios sin
# commitear» y la siguiente --upgrade se negaría a fusionar. Mientras dura el build, git lo ignora
# (skip-worktree); al salir, por la vía que sea, se devuelve a su estado y a su contenido versionado.
GENERADO="frontend/next-env.d.ts"
restaurar_generado() {
  git -C "$RAIZ" update-index --no-skip-worktree "$GENERADO" 2>/dev/null || true
  git -C "$RAIZ" checkout -- "$GENERADO" 2>/dev/null || true
}

# Root sólo para apt: pkexec (ventana gráfica de contraseña) si hay sesión gráfica, si no sudo.
como_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; } && command -v pkexec >/dev/null; then pkexec "$@"
  else sudo "$@"
  fi
}

sha_de() { sha256sum "$1" | cut -d' ' -f1; }

# descarga URL SHA256 DESTINO: baja a la caché, verifica el hash y deja el archivo en DESTINO.
CACHE="$RAIZ/tmp/descargas-linux"
descarga() {
  local url="$1" sha="$2" destino="$3" tmp
  mkdir -p "$CACHE"
  if [ -f "$destino" ] && [ "$(sha_de "$destino")" = "$sha" ]; then return 0; fi
  tmp="$CACHE/$(basename "$destino").part"
  curl -fL --retry 3 --progress-bar -o "$tmp" "$url"
  [ "$(sha_de "$tmp")" = "$sha" ] || { rm -f "$tmp"; falla "$(m "SHA-256 distinto en $url" "SHA-256 mismatch for $url")"; }
  mv "$tmp" "$destino"
}

[ "$(uname -s)" = Linux ] || falla "$(m "este instalador es para Linux" "this installer is for Linux")"
[ "$(uname -m)" = x86_64 ] || falla "$(m "sólo x86_64 (Vina, llama.cpp y xtb son binarios x86_64)" "x86_64 only (Vina, llama.cpp and xtb are x86_64 binaries)")"
cd "$RAIZ"
LOG_DIR="$RAIZ/logs"; mkdir -p "$LOG_DIR"
INICIO=$(date +%s)

# ── 0. Desinstalar (si se pidió --uninstall) ──────────────────────────────────
if [ "$DESINSTALAR" = 1 ]; then
  paso "$(m "Desinstalando MolDesign" "Uninstalling MolDesign")"
  if dpkg-query -W -f='${Status}' mol-design 2>/dev/null | grep -q "install ok installed"; then
    como_root apt-get remove -y mol-design
    nota "$(m "paquete mol-design desinstalado (tus datos en ~/MolDesign se conservaron)" \
              "mol-design package removed (your data in ~/MolDesign was preserved)")"
  else
    nota "$(m "mol-design no estaba instalado" "mol-design was not installed")"
  fi
  nota "$(m "cachés opcionales de desarrollo (no se borran automáticamente): ~/.local/share/moldesign-node, tmp/descargas-linux, python-embed/" \
            "optional dev caches (not deleted automatically): ~/.local/share/moldesign-node, tmp/descargas-linux, python-embed/")"
  exit 0
fi

# ── 1. Actualizar desde la rama de Windows (publicada en origin/main) ─────────
if [ "$ACTUALIZAR" = 1 ]; then
  paso "$(m "Actualizando desde $ORIGEN" "Upgrading from $ORIGEN")"
  rama="$(git branch --show-current)"
  [ "$rama" = linux ] || falla "$(m "estás en la rama '$rama'; la actualización se fusiona en 'linux'" "you are on branch '$rama'; upgrades are merged into 'linux'")"
  restaurar_generado
  git diff --quiet && git diff --cached --quiet \
    || falla "$(m "hay cambios sin commit en 'linux'; haz commit (o git stash) antes de actualizar" \
                  "there are uncommitted changes on 'linux'; commit (or git stash) them before upgrading")"
  git fetch --prune origin
  antes="$(git rev-parse HEAD)"
  if ! git merge --no-edit "$ORIGEN"; then
    conflictos="$(git diff --name-only --diff-filter=U || true)"
    git merge --abort || true
    falla "$(m "la fusión de $ORIGEN choca en:
$conflictos
La rama 'linux' quedó como estaba. Resuelve la fusión a mano (git merge $ORIGEN) y vuelve a correr este script." \
"merging $ORIGEN conflicts in:
$conflictos
The 'linux' branch was left untouched. Resolve the merge by hand (git merge $ORIGEN) and run this script again.")"
  fi
  if [ "$antes" = "$(git rev-parse HEAD)" ]; then
    nota "$(m "ya estaba al día con $ORIGEN" "already up to date with $ORIGEN")"
  else
    n="$(git rev-list --count "$antes..HEAD")"; f="$(git diff --name-only "$antes" HEAD | wc -l)"
    nota "$(m "$n commits nuevos; $f archivos cambiados" "$n new commits; $f files changed")"
  fi
fi

# ── 2. Paquetes del sistema ───────────────────────────────────────────────────
PAQUETES=(build-essential curl wget file git xz-utils libglib2.0-bin libwebkit2gtk-4.1-dev libxdo-dev libssl-dev
          libayatana-appindicator3-dev librsvg2-dev patchelf python3)
if [ "$SISTEMA" = 1 ]; then
  paso "$(m "Paquetes del sistema" "System packages")"
  faltan=()
  for p in "${PAQUETES[@]}"; do
    dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q "install ok installed" || faltan+=("$p")
  done
  if [ ${#faltan[@]} -gt 0 ]; then
    nota "$(m "faltan: ${faltan[*]} (se pedirá tu contraseña)" "missing: ${faltan[*]} (you will be asked for your password)")"
    como_root apt-get update
    como_root apt-get install -y "${faltan[@]}"
  else
    nota "$(m "todos presentes" "all present")"
  fi
fi

# ── 3. Toolchain: Rust, Node 24, uv ──────────────────────────────────────────
paso "Toolchain"
# shellcheck disable=SC1091
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
if ! command -v cargo >/dev/null; then
  nota "$(m "instalando Rust (rustup, perfil mínimo)" "installing Rust (rustup, minimal profile)")"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi
NODE_VERSION="v24.22.0"
NODE_ARCHIVE="node-${NODE_VERSION}-linux-x64.tar.xz"
NODE_SHA="cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008"
NODE_LOCAL="$HOME/.local/share/moldesign-node"
[ -x "$NODE_LOCAL/bin/node" ] && export PATH="$NODE_LOCAL/bin:$PATH"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  nota "$(m "instalando Node ${NODE_VERSION} fijado en $NODE_LOCAL (sin root)" "installing pinned Node ${NODE_VERSION} into $NODE_LOCAL (no root)")"
  descarga "https://nodejs.org/dist/${NODE_VERSION}/${NODE_ARCHIVE}" "$NODE_SHA" "$CACHE/$NODE_ARCHIVE"
  rm -rf "$NODE_LOCAL"; mkdir -p "$NODE_LOCAL"
  tar xJf "$CACHE/$NODE_ARCHIVE" -C "$NODE_LOCAL" --strip-components=1
  export PATH="$NODE_LOCAL/bin:$PATH"
fi
if ! command -v uv >/dev/null; then
  nota "$(m "instalando uv" "installing uv")"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
nota "cargo $(cargo --version | cut -d' ' -f2) · node $(node -v) · uv $(uv --version | cut -d' ' -f2)"

# ── 4. Runtime de Python embebido ─────────────────────────────────────────────
paso "$(m "Runtime de Python (python-embed/)" "Python runtime (python-embed/)")"
LOCK="backend/requirements-embed.lock.txt"
RECIBO="python-embed/.runtime-fuente.json"
if [ ! -x python-embed/python ]; then
  nota "$(m "no existe: aprovisionando (~2,9 GB; la primera vez tarda)" "not found: provisioning (~2.9 GB; the first time takes a while)")"
  python3 scripts/provision_python_embed_linux.py --fetch
elif [ "$(python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get('lockfile_sha256',''))" "$RECIBO" 2>/dev/null)" != "$(sha_de "$LOCK")" ]; then
  nota "$(m "cambió $LOCK: reaprovisionando (uv reutiliza su caché)" "$LOCK changed: re-provisioning (uv reuses its cache)")"
  python3 scripts/provision_python_embed_linux.py --fetch --force
else
  nota "$(m "al día con $LOCK" "up to date with $LOCK")"
fi

# ── 5. Programas de terceros (no se versionan; mismas versiones que en Windows) ─
paso "$(m "Programas de terceros" "Third-party programs")"
mkdir -p tools/vina
descarga https://github.com/ccsb-scripps/AutoDock-Vina/releases/download/v1.2.7/vina_1.2.7_linux_x86_64 \
  f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644 tools/vina/vina
chmod +x tools/vina/vina
nota "Vina $(tools/vina/vina --version 2>&1 | head -1)"

LLAMA_SHA=16d63bfb5c7e1c1656d940de398456ed2972af16ab5a0961f88c5929bc4fe58a
if [ "$(cat tools/llama/.fuente-sha256 2>/dev/null)" != "$LLAMA_SHA" ] || [ ! -x tools/llama/llama-server ]; then
  descarga https://github.com/ggml-org/llama.cpp/releases/download/b10199/llama-b10199-bin-ubuntu-x64.tar.gz \
    "$LLAMA_SHA" "$CACHE/llama-b10199-bin-ubuntu-x64.tar.gz"
  rm -rf "$CACHE/llama"; mkdir -p "$CACHE/llama" tools/llama
  tar xzf "$CACHE/llama-b10199-bin-ubuntu-x64.tar.gz" -C "$CACHE/llama"
  # El servidor y todas sus bibliotecas (ggml elige la variante libggml-cpu-*.so en tiempo de ejecución).
  ( cd "$CACHE/llama/llama-b10199" && cp -a llama-server LICENSE libllama-server-impl.so libllama.so* \
      libllama-common.so* libggml*.so* libmtmd.so* "$RAIZ/tools/llama/" )
  echo "$LLAMA_SHA" > tools/llama/.fuente-sha256
fi
nota "llama.cpp b10199 (MolChat)"

XTB_SHA=62a8d18778286e815292ee53d76ce447daf460a4dea3782c0f25cbac7019b5df
XTB_DIR=tools/xtb/xtb-6.7.1
if [ "$(cat "$XTB_DIR/.fuente-sha256" 2>/dev/null)" != "$XTB_SHA" ] || [ ! -x "$XTB_DIR/bin/xtb" ]; then
  descarga https://github.com/grimme-lab/xtb/releases/download/v6.7.1/xtb-6.7.1-linux-x86_64.tar.xz \
    "$XTB_SHA" "$CACHE/xtb-6.7.1-linux-x86_64.tar.xz"
  rm -rf "$CACHE/xtb" "$XTB_DIR"; mkdir -p "$CACHE/xtb" "$XTB_DIR/bin"
  tar xJf "$CACHE/xtb-6.7.1-linux-x86_64.tar.xz" -C "$CACHE/xtb"
  cp -a "$CACHE/xtb/xtb-dist/bin/xtb" "$XTB_DIR/bin/"
  cp -a "$CACHE/xtb/xtb-dist/share" "$XTB_DIR/"
  echo "$XTB_SHA" > "$XTB_DIR/.fuente-sha256"
fi
nota "xtb 6.7.1"

if python-embed/python scripts/stage_openbabel_tool_linux.py --check >/dev/null 2>&1; then
  nota "$(m "Open Babel: al día" "Open Babel: up to date")"
else
  nota "$(m "Open Babel: preparando el programa independiente (GPL, por subproceso)" "Open Babel: staging the standalone program (GPL, run as a subprocess)")"
  python-embed/python scripts/stage_openbabel_tool_linux.py
fi

if python-embed/python scripts/stage_tinyasr.py --check >/dev/null 2>&1; then
  nota "$(m "TinyASR (dictado MolChat): al día" "TinyASR (MolChat dictation): up to date")"
else
  nota "$(m "TinyASR: compilando libtinyasr.so y fijando pesos locales (Apache-2.0 / MIT)" "TinyASR: building libtinyasr.so and staging pinned local weights (Apache-2.0 / MIT)")"
  python-embed/python scripts/stage_tinyasr.py --write
fi

# ── 6. Dependencias del frontend ─────────────────────────────────────────────
paso "$(m "Dependencias del frontend" "Frontend dependencies")"
if [ ! -f frontend/node_modules/.package-lock.json ] || [ frontend/package-lock.json -nt frontend/node_modules/.package-lock.json ]; then
  nota "$(m "npm ci (cambió package-lock.json o no hay node_modules)" "npm ci (package-lock.json changed or node_modules is missing)")"
  ( cd frontend && npm ci --no-audit --no-fund )
else
  nota "$(m "al día con package-lock.json" "up to date with package-lock.json")"
fi

if [ "$SOLO_PREPARAR" = 1 ]; then
  min=$(( ($(date +%s) - INICIO) / 60 ))
  paso "$(m "Árbol preparado en $min min. Sin construir (--prepare-only)." "Tree ready in $min min. Not building (--prepare-only).")"
  exit 0
fi

# ── 7. Construir: puertas + release + .deb + sello ───────────────────────────
nucleos="$(nproc)"
carga="$(cut -d' ' -f1 /proc/loadavg)"
if LC_ALL=C awk -v c="$carga" -v n="$nucleos" 'BEGIN {exit !(c > n)}'; then
  nota "$(m "AVISO: carga $carga con $nucleos núcleos. La puerta de evaluación tiene 120 s por contrato" \
            "WARNING: load $carga on $nucleos cores. The evaluation gate allows 120 s per contract")"
  nota "$(m "y puede caer por falta de CPU; si cae, vuelve a correr el script con la máquina más libre." \
            "and may fail for lack of CPU; if it does, run the script again on a less busy machine.")"
fi
LOG="$LOG_DIR/install-linux-$(date +%Y%m%d-%H%M%S).log"
paso "$(m "Construyendo (puertas completas, ~10 min con la máquina libre). Registro: ${LOG#"$RAIZ"/}" \
          "Building (full gate chain, ~10 min on an idle machine). Log: ${LOG#"$RAIZ"/}")"
trap restaurar_generado EXIT
git update-index --skip-worktree "$GENERADO"
set +e
( cd frontend && npm run tauri:build ) 2>&1 | tee "$LOG"
estado="${PIPESTATUS[0]}"
set -e
restaurar_generado
[ "$estado" = 0 ] || falla "$(m "el build no pasó; mira el registro: $LOG" "the build failed; see the log: $LOG")"

VERSION="$(node -p "require('./frontend/src-tauri/tauri.conf.json').version")"
DEB="$RAIZ/frontend/src-tauri/target/release/bundle/deb/MolDesign_${VERSION}_amd64.deb"
[ -f "$DEB" ] || falla "$(m "no apareció $DEB" "$DEB was not produced")"
[ "$(sha_de "$DEB")" = "$(cut -d' ' -f1 "$DEB.sha256")" ] \
  || falla "$(m "el .deb no coincide con su sello $DEB.sha256" "the .deb does not match its seal $DEB.sha256")"
nota "$(m "paquete" "package"): ${DEB#"$RAIZ"/} ($(du -h "$DEB" | cut -f1), $(m "sellado" "sealed"))"
# Conservar el manifiesto de hashes del runtime staged junto al .deb para poder
# re-auditarlo sin reconstruir los ~3 GB desempaquetados que Tauri deja atrás.
if [ -f "$RAIZ/frontend/src-tauri/resources/runtime-manifest.json" ]; then
  cp "$RAIZ/frontend/src-tauri/resources/runtime-manifest.json" "${DEB}.runtime-manifest.json"
fi
# El árbol desempaquetado que Tauri deja junto al .deb (~3 GB) ya no sirve: el sello cubre el .deb.
rm -rf "${DEB%.deb}"

# ── 8. Instalar ──────────────────────────────────────────────────────────────
if [ "$INSTALAR" = 1 ]; then
  paso "$(m "Instalando MolDesign $VERSION (se pedirá tu contraseña)" "Installing MolDesign $VERSION (you will be asked for your password)")"
  while pgrep -x moldesign >/dev/null; do
    [ -t 0 ] || falla "$(m "MolDesign está abierto: ciérralo y vuelve a correr el script" "MolDesign is running: close it and run the script again")"
    read -r -p "    $(m "MolDesign está abierto. Ciérralo y pulsa Enter para seguir... " "MolDesign is running. Close it and press Enter to continue... ")" _
  done
  # --reinstall: mientras 1.0.4 no se cierre, cada build lleva la misma versión.
  como_root apt-get install -y --reinstall "$DEB"
  nota "$(m "instalado" "installed"): $(dpkg-query -W -f='${Package} ${Version}' mol-design) · $(m "ábrelo desde el menú o con: moldesign" "open it from the menu or run: moldesign")"
fi

min=$(( ($(date +%s) - INICIO) / 60 ))
paso "$(m "Listo en $min min." "Done in $min min.")"
