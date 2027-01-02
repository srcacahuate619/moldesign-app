# MolDesign

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial-blue.svg)](LICENSE)
[![Commercial license](https://img.shields.io/badge/commercial-license%20required-orange.svg)](COMMERCIAL-LICENSE.md)

**MolDesign es una herramienta desktop con código fuente público para auditar, producir,
organizar y transferir evidencia computacional estructural en etapas iniciales
de investigación.**

No intenta responder «¿esta molécula será un buen fármaco?». Su contrato es más
concreto:

> ¿Qué evidencia produjo esta corrida, con qué estructura y configuración, qué
> controles superó, qué incertidumbre permanece y qué sería justificable hacer
> después?

**Versión.** La última publicada es la **1.0.3** (Microsoft Store, 2026-10-22). El código está en **1.0.4**, en
desarrollo y sin publicar todavía ([cambios desde 1.0.3](docs/versions/1.0.4_cambios.md)). Corre en **Windows 10/11 x64**
y, desde la rama `linux`, en **Linux x86_64** ([cómo instalarla](#instalar-en-linux-desde-el-código)).

**Reto [FEP-06-HUM](challenge/FEP-06-HUM/README.md)** (instrucciones en inglés, [vídeo](https://youtu.be/g6BiVi3rCKI)):
¿puede quien prepara cálculos de energía libre o de dinámica molecular montar uno con sólo un paquete exportado por
MolDesign? La ronda se anunció hasta el 2026-12-06 o hasta reunir 20 revisiones admitidas. Su resultado aún no está
publicado en este repositorio.

## Dónde encaja

Los cálculos costosos parten de decisiones que a menudo quedan fuera del archivo:
qué unidad biológica se usó, qué cadenas y aguas se conservaron, cómo se trataron
huecos, metales, protonación, tautomería, estereoquímica y poses iniciales.
MolDesign aspira a ser la **capa local de confianza y transferencia** que vuelve
esas decisiones explícitas antes de entregar el sistema a otro método o equipo.

```text
hipótesis estructural
        ↓
MolDesign: audita, documenta y puede bloquear
        ↓
paquete reproducible + incertidumbres declaradas
        ↓
FEP+, OpenFE u otro cálculo externo
```

El primer caso de uso de alto valor es la preparación auditable para flujos de
energía libre. **MolDesign no ejecuta FEP**, y la versión actual todavía no está
verificada como compatible con FEP+ ni con OpenFE. Hoy produce evidencia
estructural con Vina; la exportación reproducible y la reconstrucción del paquete
por un tercero forman parte de la hoja de ruta.

Puede ser especialmente útil en transferencias entre una CRO y su cliente, un
equipo de biología estructural y uno de simulación, una core facility y un
laboratorio, o una biotech pequeña y su proveedor de FEP. No compite por ofrecer
más motores: su valor es mostrar qué se decidió, qué sigue ambiguo y cuándo aún
no está justificado pagar por el siguiente cálculo.

## Qué hace hoy

Todo corre en local y se organiza por **casos**, cada uno en su carpeta y con su historial.

- **Preparación.** Audita el receptor y los ligandos antes de evaluar: huecos del esqueleto, metales y
  cofactores medidos desde el ligando del cristal, otras especies junto al sitio, cadenas generadas por simetría,
  residuos truncados y avisos del propio depósito. Cada sistema queda `READY`, `REVIEW` o `BLOCKED`, con el motivo.
- **Evaluación.** Docking con AutoDock Vina 1.2.7: poses, mapa 2D de contactos, validación física con
  PoseBusters, avisos y procedencia completa. Se exporta un dossier PDF (en castellano o inglés) y un paquete que un
  tercero puede verificar con `scripts/verify_dossier_package.py`.
- **Batch.** Cohortes de ligandos contra uno o varios receptores.
- **Moldex.** Compara corridas, y sólo resta índices cuando las dos son comparables.
- **Catálogo de receptores** en tres secciones. **Verificados**: 8T69 (VMAT2), el único con pose reproducida y
  calibración medida. **Tus receptores**: PDB, mmCIF, estructuras ya preparadas o PDBQT. **Demostración**: los 381
  del catálogo, sin calibrar.
- **Molcy** (beta). Fotos y vídeo de una corrida con Blender y Molecular Nodes, que se descargan a petición. El
  vídeo requiere GPU.
- **MolChat.** Asistente científico opcional (modelo local `llama.cpp` descargable desde Opciones ▸ Modelos, o vía API con clave propia) con **dictado de voz offline** opcional (TinyASR, cerrado por omisión hasta que el usuario autoriza el micrófono). Es un programa GPL aparte.
- **Péptidos.** ESMFold pliega el péptido y Vina lo acopla. Los pesos (8,4 GB) se descargan a petición.
- **Interfaz** en castellano e inglés.

El instalador lleva Python científico, FastAPI, Vina, xTB, Open Babel (como programa GPL independiente),
rescoring, el selector de pose, las estructuras curadas, el motor de Molcy, el servidor de MolChat y el
transcriptor offline TinyASR (~33 MB). Los pesos grandes (ESMFold, modelos GGUF locales) y Blender sólo se
descargan cuando se piden. Una vez descargados, la aplicación funciona sin red.

## Estado publicable de cada pipeline

Los tres protocolos están implementados y ejecutan. Eso no los hace
equivalentes: lo que cada uno permite **afirmar** es distinto, y esta tabla es
la fuente. Ante cualquier discrepancia con otro documento, manda ésta.

| Pipeline | Estado publicable |
|---|---|
| **M4 — molécula pequeña** | Operativo como evidencia exploratoria; los modelos declaran aplicabilidad limitada y se abstienen fuera de su dominio |
| **M5-Zn — metaloenzimas** | Infraestructura operativa; **ningún perfil positivo científicamente liberable**. Ver [corrigendum](docs/77_CORRIGENDUM_SITIO_DEL_BENCHMARK_M5_ZN.md) |
| **Péptidos — ESMFold + Vina** | Transferencia implementada y verificada; el docking sigue siendo **científicamente experimental**. Ver [decisión](docs/76_DECISION_TRANSFERENCIA_ESMFOLD_A_LIGANDO_V1.md) |

Que una prueba pase demuestra que el programa hace lo especificado. La validez
científica exige benchmark, controles, dominio de aplicabilidad y validación
externa, y se declara por separado.

## Qué MolDesign no afirma

- Docking no demuestra unión, eficacia ni seguridad.
- Un score no es probabilidad de éxito experimental.
- La ausencia de una alerta no prueba ausencia de artefactos.
- La interpretación final y la validación experimental corresponden al
  laboratorio.

## Qué produce hoy cada pipeline

Hay tres protocolos, y **sólo uno entrega un número**. No es un defecto oculto:
los otros dos se abstienen a propósito y dicen por qué. Conviene saberlo antes
de instalar, para no leer una abstención como un fallo.

| Protocolo | Qué hace hoy |
|---|---|
| **M4** — molécula pequeña | **Funciona de extremo a extremo.** Vina produce, puntúa y ordena las poses. XGBoost y CL-GNN se ejecutan y se conservan como señales experimentales **sin peso en el ranking**, y el selector de pose sólo recomienda: la pose principal sigue siendo la top-1 de Vina. Es el camino que sostiene el producto. |
| **M5-Zn** — metaloenzimas | **Ningún perfil produce `VALIDATED`.** Existe para tres estructuras (3DC3, 1GKC, 1O86). MMP9 y ACE están en cuarentena desde el corrigendum del 2026-09-04: sus benchmarks no acoplaron en el sitio del zinc catalítico. CA2/3DC3 exige la señal GNN-D, que **no tiene productor en producción**, así que devuelve `NOT_EVALUATED_MISSING_COMPONENT` nombrando el componente que falta. |
| **Péptidos** | **Se abstiene sin los pesos de ESMFold** (8,4 GB, descarga bajo demanda) y lo declara pidiendo la descarga. Con el sidecar disponible corre, pero su ciencia **no está validada**: está probado que carga y sirve poses, no que las poses sean buenas. |

Que un protocolo se abstenga con el motivo escrito es el comportamiento
correcto de este producto —la abstención es una salida válida, no un error— pero
no es lo mismo que funcionar. Ver
[`docs/77_CORRIGENDUM_SITIO_DEL_BENCHMARK_M5_ZN.md`](docs/77_CORRIGENDUM_SITIO_DEL_BENCHMARK_M5_ZN.md)
y `backend/services/pipeline/protocols/m5/ejecucion.py`, que lo dice en su
propia cabecera.

## Dos vías para obtener MolDesign

Según tu perfil, no necesitas pasar por el mismo proceso:

| Perfil | Qué necesitas | Cómo entrar |
|---|---|---|
| **Usuario final** (investigar y usar la app) | Instalador autocontenido con Python, Vina, xTB, Open Babel, Molcy, MolChat y TinyASR (~33 MB) ya empaquetados | **Windows:** [Microsoft Store](https://apps.microsoft.com/detail/9N96SW3GBK8V) (MSIX firmado).<br>**Linux x86_64:** `bash scripts/install_linux.sh` (genera e instala el `.deb`). |
| **Evaluador, auditor o desarrollador** (fork / clon limpio) | Ejecutar pruebas/CI, auditar experimentos sellados o compilar tu propio instalador Windows/Linux | Sigue [Desarrollo](#desarrollo) y [CONTRIBUTING.md](CONTRIBUTING.md) §2-§4. |

## Instalar en Windows

El canal público de instalación es [Microsoft Store](https://apps.microsoft.com/detail/9N96SW3GBK8V), para Windows 10/11 x64. La Store gestiona la instalación y las actualizaciones de su paquete MSIX firmado (que incluye el runtime completo y el dictado offline TinyASR). La versión del código en desarrollo puede adelantarse a la publicada en la Store.

Para construir un instalador propio (NSIS o MSIX), sigue [BUILD_GUIDE.md](BUILD_GUIDE.md) y [CONTRIBUTING.md](CONTRIBUTING.md). WebView2 es necesario; su instalación puede requerir conexión. Los builds NSIS propios no tienen firma Authenticode: conserva el SHA-256 y el manifiesto de tu build para verificar esos mismos bytes. No hay instaladores públicos en GitHub Releases en este corte del repositorio.

[El documento 55](docs/55_MVP_DESKTOP_RELEASE.md) conserva evidencia histórica de 1.0.0; su tamaño y checksum no describen la instalación actual.

## Instalar en Linux (desde el código)

El port a Linux se construye con las mismas dieciséis puertas que el instalador de Windows y queda instalado como
cualquier otra aplicación, con su entrada en el menú. Se ha probado en Ubuntu 24.04 x86_64 (KDE/X11). El script usa
`apt`, así que sólo sirve en distribuciones basadas en Debian, y fuera de Ubuntu 24.04 no se ha comprobado.

    git clone https://github.com/srcacahuate619/moldesign-app.git
    cd moldesign-app
    bash scripts/install_linux.sh

*(Mientras exista la rama separada `linux`, añade `-b linux` al `git clone`.)*

El script instala lo que falte y pide la contraseña sólo para los paquetes del sistema: Rust, Node 24 y `uv`,
el runtime de Python (~3 GB), Vina, llama.cpp, xTB (verificados por SHA-256), Open Babel y **TinyASR**
(`scripts/stage_tinyasr.py --write`, compilado desde el commit fijado con pesos Apache-2.0/MIT verificados por SHA-256).
Después construye el paquete `.deb`, lo sella e instala.
Con la máquina libre, el build tarda unos 10 minutos; la primera vez, la descarga del runtime añade más. Hacen falta
unos 25 GB libres para construir; instalada, la aplicación ocupa 3 GB.

Para actualizar a cambios nuevos:

    bash scripts/install_linux.sh --upgrade

Cada opción tiene nombre en inglés y en castellano (`--help`/`--ayuda`). Lo que no es igual que en Windows (el golden
propio, la ausencia de la traza de búsqueda de Vina y lo que está sin probar) está en
[docs/103_PORT_LINUX.md](docs/103_PORT_LINUX.md).

## Desarrollo

> **Auditar o reproducir desde un fork:** [CONTRIBUTING.md](CONTRIBUTING.md) §2-§4 reúne los
> comandos exactos de la CI (Windows y Linux), el aprovisionamiento del runtime, el build y la
> verificación de los experimentos sellados (193 en el repositorio público al 2026-12-22, con
> FEP-06-PRE y FEP-06-PRE-2 retenidos hasta cerrar la ronda FEP-06-HUM; `python scripts/validar_sellos.py --check`
> da la cifra vigente).

### Un clon no basta: qué viaja en Git y cómo se aprovisiona cada plataforma

`git clone` trae todo el código, los manifiestos, los hashes, las 381 estructuras curadas y los pesos propios
versionados en `rescoring/artifacts/`. **No trae** binarios compilados por plataforma ni pesos grandes (el intérprete
embebido, Vina, Open Babel, xTB, llama.cpp ni TinyASR): se mantienen fuera del historial de Git por tamaño,
portabilidad entre Windows/Linux y trazabilidad por SHA-256. Sin el intérprete embebido (`python-embed/python.exe` en
Windows, `python-embed/python` en Linux) no arranca `tauri dev`.

Lo primero, siempre (en Windows o Linux), es preguntar qué falta sin escribir nada ni tocar la red:

    python scripts/bootstrap_dev_tree.py --check

Dice pieza por pieza qué falta (incluido Open Babel y el dictado offline TinyASR), si bloquea o sólo degrada, y el
comando exacto para tu sistema operativo:

- **En Windows:** aprovisiona el runtime base fijado por revisión y SHA-256 (añade `--con-tinyasr` o ejecuta
  `python scripts/stage_tinyasr.py --write` aparte para incluir también el dictado offline de ~33 MB):

      python scripts/bootstrap_dev_tree.py --fetch --con-tinyasr

- **En Linux:** aprovisiona el runtime, los motores nativos, Open Babel y TinyASR desde sus orígenes oficiales:

      bash scripts/install_linux.sh --prepare-only

Sin `tools/tinyasr/` el resto de MolDesign y MolChat compila y funciona con normalidad: el servidor de voz declara
honestamente `stt='none'` (`reason='motor'`) y nunca descarga pesos en secreto ni envía audio a internet. Con
`tools/tinyasr/` materializado, el dictado offline viaja empaquetado dentro del instalador (MSIX, NSIS y `.deb`).

El runtime base de Windows se aprovisiona por separado en desarrollo —fijado por revisión inmutable y SHA-256 en el
recibo del runtime, y verificado antes de extraer—. La aplicación instalada no descarga ese runtime: ya viaja dentro
del bundle. Open Babel se materializa como programa externo sólo durante el staging de la máquina de build; los
usuarios finales reciben el binario verificado. Los módulos pesados de Qwen, ESMFold y Blender sí son descargas
opcionales del launcher.

Ese archivo se reconstruye desde este repositorio:

    python scripts/build_base_archive.py            # lo genera
    python scripts/build_base_archive.py --check    # ¿coincide con el publicado?

y la lista exacta de lo que hay dentro del intérprete distribuido vive en
[`backend/requirements-embed.lock.txt`](backend/requirements-embed.lock.txt),
medida sobre el propio `python-embed`, no resuelta contra el entorno de quien
compila.

> `backend/requirements-desktop.lock.txt` describe otra cosa: el entorno de
> desarrollo con el Python del sistema. No sirve para reconstruir el runtime
> distribuido, y su cabecera lo dice.

### Construir

Frontend:

    cd frontend
    npm ci
    npm run test:run
    npm run build:desktop

Aplicación desktop en desarrollo:

    cd frontend
    npx tauri dev

Instalador autocontenido, con el árbol ya aprovisionado:

    cd frontend
    npm run tauri:build

`beforeBuildCommand` de `src-tauri/tauri.conf.json` encadena dieciséis puertas
(la lista completa está en `AGENTS.md`, «Construir») y Tauri las ejecuta solo. Las que gobiernan el orden:

    check:openbabel-fuente   `tools/openbabel/` coincide con su manifiesto y
                             convierte una molécula de verdad
    check:molcy-motor        `tools/molcy/` (motor de vídeo, GPL-3.0-or-later) es
                             íntegro y no lleva rutas de ninguna máquina
    stage:desktop            copia backend, Python, rescoring y herramientas a
                             src-tauri/resources/ (artefacto de build: se borra
                             y se regenera entero en cada pasada)
    check:openbabel          la frontera GPL, medida SOBRE EL BUNDLE staged
    verify:desktop-runtime   comprueba el runtime staged antes de empaquetar
    check:dossier-embebido   el dossier del runtime embebido coincide con el de
                             desarrollo

**El orden no es opcional.** `resources/` no está versionado, así que un árbol
de trabajo puede tener un staging viejo. Empaquetar sin re-stagear produce un
instalador con un backend atrasado — y el fallo es silencioso: las etapas del
pipeline se importan dentro de `try/except` para que su fallo no tumbe un
docking terminado, de modo que un módulo ausente degrada a `None` sin error. La
app arrancaría, pasaría `/health` y produciría evaluaciones sin validación
física ni selector de pose.

`verify:desktop-runtime` lo comprueba explícitamente: compara el backend staged
contra el del repositorio archivo por archivo, y verifica que las dependencias
científicas declaradas en `requirements.txt` estén realmente en el Python
empaquetado. También bloquea secretos y estado local, verifica hashes, importa
el stack científico, ejecuta Vina, arranca FastAPI y valida `/health`.

En Windows, antes de stagear, cierra `llama-server.exe` y cualquier backend en marcha: un
`.dll` cargado no se puede reemplazar en Windows. `stage:desktop` lo detecta y
aborta **sin** borrar el staging anterior.

## Documentación clave

- [AGENTS.md](AGENTS.md): lo que el producto es hoy, medido, y las restricciones para quien toca el código.
- [Índice de la documentación](docs/INDEX.md): qué documentos están vigentes y cuáles son históricos.
- [Cambios de 1.0.4](docs/versions/1.0.4_cambios.md), la versión en desarrollo.
- [Port a Linux](docs/103_PORT_LINUX.md): receta, actualización desde `main` y lo que no es equivalente.
- [Mapa de alineación del producto](docs/53_MAPA_ALINEACION_PRODUCTO.md).
- [Roadmap científico/producto](docs/50_ROADMAP.md).
- [Limitaciones científicas](docs/19_LIMITATIONS.md): postmortem de julio de 2026; su nota de vigencia dice qué ya no describe el código.
- [Arquitectura desktop](docs/ARCHITECTURE_DESKTOP.md).
- [Evidencia histórica del instalador 1.0.0](docs/55_MVP_DESKTOP_RELEASE.md).

## Licencias

- Código y modelos propios ligeros: PolyForm Noncommercial 1.0.0 — [LICENSE](LICENSE) y [LICENSE-MODELS](LICENSE-MODELS).
- Uso comercial: requiere un acuerdo escrito separado — [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md).
- MolDesign es *source-available*, no software de código abierto según la definición OSI.
- Programas independientes bajo GPL en el instalador: Open Babel (GPL-2.0-only), Molcy y MolChat (GPL-3.0-or-later); ver [docs/LICENSING.md](docs/LICENSING.md).
- Dependencias binarias: sus licencias respectivas, incluidas en los
  componentes distribuidos cuando corresponda.

## Contribuir

Consulta [CONTRIBUTING.md](CONTRIBUTING.md). Se requiere CLA antes de integrar
la primera contribución.
