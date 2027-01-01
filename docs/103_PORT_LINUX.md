# 103 · Port a Linux (rama `linux`)

> Este documento vive en la rama `linux` y puede copiarse tal cual a `main`. Los scripts que
> cita (`scripts/install_linux.sh` y los `*_linux.*`) sólo existen en `linux`. Las reglas para que
> el trabajo de `main` siga funcionando en Linux están en `AGENTS.md`, sección «Plataformas».
> El resumen completo de novedades y cambios de la instantánea 1.0.4 en esta rama está en
> [`versions/1.0.4_linux_novedades.md`](versions/1.0.4_linux_novedades.md).

Fecha: 2026-12-22. Equipo de medida: Ubuntu 24.04 (KDE/X11), x86_64, 4 núcleos,
13 GB de RAM, GPU AMD Vega (sin CUDA).

MolDesign corre en Linux como aplicación de escritorio instalada (`.deb`), con el
mismo árbol, la misma cadena de puertas y los mismos datos de usuario
(`~/MolDesign/data`) que en Windows. Este documento dice qué cambió, qué se midió
y qué NO es equivalente entre plataformas.

## Cómo construir

Paquetes del sistema (una vez):

    sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
      libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf

Rust estable (rustup), Node 24 y `uv`. Después, desde la raíz:

    python3 scripts/provision_python_embed_linux.py --fetch   # runtime (~2,9 GB)
    python-embed/python scripts/stage_openbabel_tool_linux.py # Open Babel GPL, por subproceso

Binarios oficiales que no se versionan (mismas versiones que en Windows):

| Ruta | Origen | SHA-256 del archivo descargado |
|---|---|---|
| `tools/vina/vina` | AutoDock Vina 1.2.7 `vina_1.2.7_linux_x86_64` | `f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644` (binario) |
| `tools/llama/` | llama.cpp b10199 `llama-b10199-bin-ubuntu-x64.tar.gz` (servidor + `.so`) | `16d63bfb5c7e1c1656d940de398456ed2972af16ab5a0961f88c5929bc4fe58a` |
| `tools/xtb/xtb-6.7.1/{bin/xtb,share/}` | xtb 6.7.1 `xtb-6.7.1-linux-x86_64.tar.xz` (estático) | `62a8d18778286e815292ee53d76ce447daf460a4dea3782c0f25cbac7019b5df` |

Y desde `frontend/`:

    npm ci
    npm run tauri:build      # puertas + release + .deb + sello

`tauri.linux.conf.json` (Tauri lo fusiona solo en Linux) cambia el destino del
paquete de `nsis` a `deb`. La cadena de puertas de `tauri.conf.json` es la
misma: ninguna se quitó ni se relajó para Linux.

Instalar: `sudo apt install ./src-tauri/target/release/bundle/deb/MolDesign_<versión>_amd64.deb`.

## Un solo comando: instalar y actualizar

Todo lo anterior lo hace `scripts/install_linux.sh` (alias en castellano:
`scripts/instalar_linux.sh`), desde la raíz del clon en la rama `linux`:

    bash scripts/install_linux.sh             # prepara lo que falte, construye y instala
    bash scripts/install_linux.sh --upgrade   # antes fusiona los commits nuevos de origin/main

Cada opción tiene nombre en inglés y en castellano: `--upgrade`/`--actualizar`,
`--from`/`--origen <ref>`, `--prepare-only`/`--solo-preparar`,
`--no-install`/`--sin-instalar`, `--no-system`/`--sin-sistema`, `--help`/`--ayuda`.
Los mensajes salen en castellano con un locale `es_*` y en inglés en cualquier
otro caso.

Es idempotente: sólo rehace lo que cambió. Reaprovisiona `python-embed/` si
cambió el SHA-256 de `backend/requirements-embed.lock.txt` (lo compara con
`.runtime-fuente.json`), corre `npm ci` si `package-lock.json` es más nuevo que
`node_modules`, y baja Vina, llama.cpp y xtb sólo si faltan o no coinciden con
su SHA-256. La cadena de puertas corre siempre entera (~10 min con la máquina
libre; con otros trabajos pesados en paralelo pasó de 45 min). Instala con
`apt-get install --reinstall` (mientras 1.0.4 siga abierta, cada build lleva la
misma versión) y pide la contraseña con `pkexec` si hay sesión gráfica.
`frontend/next-env.d.ts` lo reescribe `next build` en cada build; el script lo
restaura para que el árbol quede limpio y la siguiente actualización pueda fusionar.

**De dónde vienen las actualizaciones.** El desarrollo ocurre en Windows y se
publica en `origin/main` (el árbol público, AGENTS.md restricción 8). La rama
`linux` sale de `origin/main` y le suma el port; `--actualizar` hace
`git fetch` + `git merge origin/main` y se detiene sin tocar nada si hay
conflicto, listando los archivos. El port está escrito para que la fusión sea
limpia: todo lo de plataforma vive en archivos nuevos
(`rutas_plataforma.py`, `py-embebido.mjs`, `*_linux.*`, `tauri.linux.conf.json`)
y, en los archivos compartidos, en ramas `if` por plataforma que en Windows no
cambian nada. Si algún día esos cambios entran también en la rama de Windows,
la rama `linux` deja de divergir y las fusiones no pueden chocar.

**Si la fusión choca.** El script se detiene antes de tocar nada. A mano:

    git merge origin/main          # deja los conflictos marcados
    git status                     # qué archivos chocan

- En un archivo de código, conserva lo que trae `main` y vuelve a meter la rama de
  plataforma de `linux` (el `if ES_LINUX`, el `#[cfg(unix)]`, el nombre tomado de
  `rutas_plataforma`). La lógica nueva manda; el port sólo añade la variante de Linux.
- En `frontend/package-lock.json`, toma el de `main` y regenera:
  `git checkout --theirs frontend/package-lock.json && (cd frontend && npm install)`.
  Revisa después que `next` quede en la versión que espera `package.json`.
- `git add` de lo resuelto, `git commit`, y otra vez `bash scripts/install_linux.sh`.
  Si una puerta cae, el registro está en `logs/install-linux-*.log`.

## Qué cambió en el código

- **Intérprete.** CPython 3.11.9 de python-build-standalone (20240814), no el
  embeddable de python.org. `python-embed/python` es un lanzador POSIX que hace
  `exec` de `bin/python3.11` (conserva el PID; no es un enlace porque los
  empaquetadores los resuelven de formas distintas). torch sale del índice CPU.
  Receta reproducible: `scripts/provision_python_embed_linux.py`.
- **Nombres por plataforma en un solo sitio:** `scripts/rutas_plataforma.py`
  (Python) y `frontend/scripts/py-embebido.mjs` (scripts npm), espejo de las
  constantes de `backend.rs`.
- **Open Babel.** El ELF necesita `BABEL_LIBDIR`/`BABEL_DATADIR`; `bin/obabel` es
  un lanzador que los fija y hace `exec` de `bin/obabel.bin`. Manifiesto propio
  (`openbabel-manifest.linux.json`, 197 archivos) y el mismo contrato de
  frontera G1–G9: subproceso, hash por archivo, versión reportada.
  `stage_openbabel_tool.py` delega en `stage_openbabel_tool_linux.py`.
- **Ciclo de vida del backend (Rust).** En Unix el backend arranca en su propio
  grupo de procesos; al cerrar se envía SIGTERM al grupo, hasta 3 s de gracia y
  SIGKILL. La espera termina en cuanto no queda nadie en marcha: se lee
  `/proc/<pid>/stat`, porque un zombi sigue contestando a `kill(pid, 0)` y con eso
  se esperaban siempre los 3 s (2027-01-01). SIGINT/SIGTERM/SIGHUP a la app se reenvían al grupo. Se descartó
  `PR_SET_PDEATHSIG`: el spawn ocurre en un hilo de `spawn_blocking` y esa señal
  se dispara cuando muere el HILO, no el proceso.
- **Papelera.** `case_delete` usa `gio trash` (especificación freedesktop, la
  Papelera de Dolphin/Nautilus): sigue siendo reciclar, nunca borrar.
- **Puertas.** `verify_desktop_bundle.py` sustituye la comprobación PE/DLL por
  `ldd` sobre los 903 ELF del bundle, con dos ausencias aceptadas y razonadas
  (binario de pruebas de torch; capa TBB opcional de numba).
  `verify_embedded_dossier.py` aísla también `HOME`, porque en Linux
  `~/MolDesign` cuelga de él (antes escribía en los datos reales).
  `sellar-instalador.mjs` sella el `.deb`.
- **Pruebas de Open Babel** dejaron de saltarse en Linux: tenían `obabel.exe`
  escrito a mano. 76/76 pasan.

## Qué NO es equivalente (leer antes de comparar resultados)

1. **Golden e2e propio.** `backend/tests/goldens/e2e_vina_3f75.linux.json`:
   afinidad pro −5,679 kcal/mol frente a −5,634 en Windows. Causas medidas: el
   receptor sólo difiere en finales de línea (LF frente a CRLF; convertido a
   CRLF reproduce el hash de Windows), pero el PDBQT del ligando sí cambia
   (conformero de RDKit) y Vina es otro binario. Determinista: dos ejecuciones
   seguidas dan los mismos hashes.
2. **Sellos «Verificado» medidos en Windows** (p. ej. 8T69, `CAL-D-01-R4-2-VMAT2-8T69`):
   Meeko conserva su salida nativa por plataforma (CRLF en Windows, `8fc027ca…`, manteniendo
   invariante la receta 7 y el golden de Windows; LF en Linux, `0e7380d4…`, que convertido a
   CRLF reproduce byte a byte el `8fc027ca…` sellado en Windows, bajo guardián en
   `backend/tests/test_seccion_catalogo.py`). Sin embargo, medido el 2026-12-27 sobre
   `8T69` + `YHL (3R,11bR)` en Linux (Vina 1.2.7, RDKit 2025.9.6), el conformero 3D y el
   binario Linux dan 4 de 5 semillas ≤ 2 Å (frente a 5/5 en Windows) y el panel de 89 Ki
   no se ha remedido en Linux. Por eso el sello declara `plataforma_medida: "windows"` y
   la interfaz, el dossier y el PDF muestran «Verificado (medido en Windows; no reproducido
   en Linux)» en vez de trasladar la medida en silencio.
3. **Sin traza de búsqueda de Vina.** `vina_trace` existe sólo para Windows, así
   que en Linux no hay vídeo de la búsqueda de Molcy. La puerta lo declara.
4. **Visor PDF embebido en WebKitGTK.** La ventana de Tauri en Linux usa WebKitGTK,
   que no incluye un complemento nativo de vista previa PDF dentro de `<iframe src="blob:…">`.
   En lugar de mostrar un recuadro vacío (o añadir `pdfjs-dist` al bundle), tanto el
   dossier del caso como el informe de Lotes muestran un panel de respaldo con el nombre
   del archivo, el botón para descargar el PDF y la opción de intentar el visor embebido.
5. **Sin probar en Linux:** el render Blender con GPU dedicada NVIDIA y la ruta CUDA de
   MolChat (en este equipo AMD Vega, las tomas y fotos de Molcy se verificaron en CPU).
6. **MolChat:** llama-server b10199 viaja; el modelo `.gguf` se descarga desde
   Opciones ▸ Modelos, como en Windows.

## Next.js

Durante el port, `next build` se detuvo por 7 avisos moderados de Next 16.4.3
(GHSA-mfr8-8qww-v76h, -vc7v-qv4w-wrv8, -7qx7-33qx-rqx2, -f3mh-rxg3-f5g2,
-pc58-hwjq-p385, -rhh4-g77r-r9qj, -vvgp-ww4w-46vf). Todos tocan el servidor de
Next (caché `use cache`, optimizador de imágenes, Edge, autoalojado); el
escritorio es export estático y no lo lleva, pero la build web sí. Para poder
construir se subió a 16.5.3 (`next` y `eslint-config-next`). Se hizo sin
consultar y el propietario lo aprobó después (2026-12-22) para la rama `linux`;
la rama de Windows se actualizará por su lado. Typecheck limpio y 2933 pruebas
de Vitest en verde.

## Medidas

- Aplicación instalada (`.deb`), lanzada como desde el menú: `/health` sano a los
  8,9 s, con Vina, Open Babel, RDKit, SQLite y el manifiesto de modelos. Al cerrarla
  con SIGTERM, el motor muere en 1 s y no deja procesos ni puertos.
- Arranque del motor (2027-01-01), tres veces cada uno y alternando, con el disco ya en
  caché: 8,3–13,1 s el paquete instalado antes y 4,1–4,7 s el `.deb` nuevo desempaquetado.
  Al copiar, Tauri cambia las fechas, y Python descartaba 1 038 de los 1 185 `.pyc` del
  arranque y los recompilaba cada vez. Ahora se validan por contenido (`checked-hash`) y
  `verify_desktop_bundle.py` rechaza un paquete que los lleve por fecha.
- En desarrollo, el primer arranque frío del backend tardaba ~40 s.
- Build completo (`npm run tauri:build`): 9 min 47 s con la máquina libre. Con otros
  dos trabajos pesados en paralelo pasaba de 45 min.
- Puerta de evaluación: 31–45 s por contrato con la máquina libre y 44–57 s con la CPU
  compartida (presupuesto: 120 s).
- Disco: runtime 3 GB, staging de recursos 3,1 GB, `target/release` ~8 GB después
  de que el instalador borra el `.deb` desempaquetado, y `node_modules` 2 GB.
  Instalada ocupa 3,1 GB (el `.deb` pesa 1,4 GB).
- 106/106 pruebas de Rust; clippy `-D warnings` limpio. 382 pruebas de
  `scripts/tests` y de las del backend que miran el bundle, 9 saltadas.
- Todas las puertas de la cadena de build en verde.

## Retirada de `/ciencia` (`DEC-01`, 2026-12-28)

- **Fase 1 (aplicada en 1.0.4):** retirada la pestaña `/ciencia` de la barra de
  navegación (escritorio y móvil) y el enlace interno desde la tarjeta «Ciencia abierta»
  de la portada. La ruta `/ciencia` y el enlace offline `/ciencia?exp=...` del sello
  verificado (`8T69` en `InsigniaDelCatalogo.tsx`) permanecen activos para no romper la
  verificación sin red.
- **Fase 2 (pendiente):** eliminar físicamente la ruta `frontend/app/ciencia` y sus
  activos una vez que el sitio web público (`https://moldesign.amezcua-dev.com/`) aloje
  anclas estables por experimento y se defina la experiencia offline del sello.
