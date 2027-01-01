# 104 — Proyectos abiertos candidatos a integrarse

Revisión de sólo lectura · 31 de diciembre de 2026 · rama `linux`, commit `2f0f4837`.

Inventario de lo que MolDesign embebe hoy con su licencia, los huecos frente a lo que es
estándar en el campo, y 60 proyectos abiertos evaluados como candidatos, con el veredicto
de licencia de cada uno contra la frontera de copyleft de este repositorio.

**Cada licencia se leyó del repositorio del propio proyecto, no de memoria.** Donde no se
pudo confirmar, el documento lo dice y §7 las lista todas. Las fechas son las que publican
el repositorio o PyPI. No se midió nada ni se instaló nada: es lectura, y sus
recomendaciones son propuestas, no resultados sellados.

Documentos relacionados: [`50_ROADMAP.md`](50_ROADMAP.md) §3 (cartera H) y §11.1 (MLIP),
[`103_PORT_LINUX.md`](103_PORT_LINUX.md), y
[`../frontend/public/legal/THIRD_PARTY_NOTICES.md`](../frontend/public/legal/THIRD_PARTY_NOTICES.md).

---

## Antes de nada: una corrección que cambia todo el análisis

El encargo con el que empecé decía que MolDesign se distribuye bajo **AGPL-3.0**. No es así.
`LICENSE` dice, en su primera línea:

> PolyForm Noncommercial License 1.0.0 — Copyright 2026 Johan Amezcua

Y hay un `COMMERCIAL-LICENSE.md` aparte. Esto importa porque **PolyForm Noncommercial no es
compatible con la GPL**: no puedes combinar código GPL con código PolyForm y distribuir el
resultado. Por eso Open Babel va como proceso aparte, por eso MolChat y Molcy se publican en
repositorios propios bajo GPL-3.0-or-later, y por eso `backend/utils/pocket_detector.py`
reimplementa fpocket desde cero en vez de usarlo.

Tu puerta real, entonces, es más estricta que una de copyleft normal:

| Licencia | Veredicto para MolDesign |
|---|---|
| MIT, BSD-2/3, Apache-2.0, ISC | Entra en proceso, sin más trámite |
| MPL-2.0 (gemmi, certifi, 5 crates) | Entra; copyleft por archivo, ya lo gestionas |
| LGPL-2.1 / LGPL-3.0 | Entra, pero va al documento de relinking (`SOURCE_CODE_AND_RELINKING.md`) |
| GPL-2.0 / GPL-3.0 | **Sólo proceso separado**, invocado por CLI, nunca `import` |
| AGPL-3.0 | No merece la pena. Ya retiraste `padelpy` por esto |
| Licencias académicas o no comerciales | **Prohibidas**: `COMMERCIAL-LICENSE.md` las rompe |

Esa última fila es nueva y es la que más candidatos descarta: varios de los modelos de
machine learning más conocidos del campo tienen el código permisivo y **los pesos bajo
licencia académica**. Lo verás marcado abajo.

Y una observación que el propio `docs/50_ROADMAP.md:265` ya hace: cambiar la licencia del
código es «incorrecto hoy mientras Open Babel se importe». Varias de las recomendaciones de
abajo reducen tu dependencia de Open Babel, así que empujan en esa dirección.

---

## 1. Qué llevas embebido hoy

Fuente: `frontend/public/legal/THIRD_PARTY_NOTICES.md` y `backend/requirements-embed.lock.txt`
(175 pines, que es lo que de verdad viaja).

### Permisivas, sin obligación

AutoDock Vina 1.2.7 y tu `vina_trace` (Apache-2.0) · RDKit 2025.9.6 (BSD-3) ·
PoseBusters 0.6.5 (BSD-3) · Dimorphite-DL 2.0.2 (Apache-2.0) · ADMET-AI 2.0.1 (MIT) ·
RTMScore, snapshot vendorizado (MIT) · llama.cpp b10199 (MIT) · asn1crypto (MIT) ·
ReportLab 4.2.0 (BSD-3) · Ketcher 3.18.0 (Apache-2.0) · Mol\* 5.9.0 (MIT) ·
3Dmol.js 2.5.4 (BSD-3) · Tauri 2.11.5 (Apache-2.0 OR MIT) · Next.js / React (MIT).

Y un montón de ciencia que el encargo no nombraba y conviene tener presente, porque cambia
qué te hace falta: **OpenMM 8.5.2, pdbfixer 1.12, ProLIF 2.1.0, MDAnalysis 2.10.0,
biopython 1.87, chemprop 2.2.4, mordredcommunity 2.0.7, descriptastorus 2.8.0,
aimsim_core 2.2.3, torch-geometric 2.8.0, xgboost 3.2.0, lightgbm, shap, onnxruntime,
faster-whisper** y **ProDy 2.3.1 sólo en Windows** (`sys_platform == "win32"` en el lock).

### Con obligación, ya declarada

| Componente | Licencia | Cómo la gestionas |
|---|---|---|
| Meeko 0.7.1 | LGPL-2.1-or-later | Documento de relinking |
| MDAnalysis 2.10.0 + GridDataFormats 1.2.0 | LGPL-3.0-or-later | Documento de relinking |
| xTB 6.7.1 | LGPL-3.0-or-later | Proceso separado |
| paramiko 5.0.0 | LGPL-2.1 | Transitiva de `fsspec`, nadie la importa |
| rpc-websockets 9.3.9 | LGPL-3.0-only | **En el bundle JS minificado** — es el hallazgo A7 de la revisión del 23 de diciembre, y sigue abierto |
| gemmi 0.7.5, certifi, tqdm, 5 crates Rust | MPL-2.0 | Copyleft por archivo |
| Open Babel 3.1.1.23 | GPL-2.0-only | Proceso separado, con guarda en CI |
| Molcy, MolChat | GPL-3.0-or-later (obra propia) | Repositorios aparte |
| **TabPFN 8.0.8** | **Prior Labs License 1.2** | Exige atribución de producto. Es la única licencia propietaria del árbol |

### Lo que ya resolviste a mano por la licencia

- `backend/utils/pocket_detector.py` reimplementa fpocket (GPL-2.0) con teselación de
  Delaunay y alpha spheres. «Cero dependencias nuevas», dice su contrato.
- `backend/services/targets/lector_pqr.py` **lee** PQR de PDB2PQR/PROPKA, pero no los
  empaqueta: el usuario tiene que traer el PQR ya hecho de fuera.
- `tools/smina/` existe y sólo contiene `test.smi`. smina no está embebido.
- `backend/services/diffdock/service.py` es sólo una capa cliente: exige API externa o GPU.

---

## 2. Los huecos

No los invento: salen de tu propio código y de tu propio roadmap.

### Hueco 1 — El tautómero se enumera pero no se ordena por energía

Es el hueco número uno del proyecto y lo dice tu propio fichero.
`backend/chem/declaracion_tautomeros.py:31`:

> «No estima poblaciones ni descarta candidatos: eso requiere un modelo energético validado,
> y cuando exista entrará como capa aparte, con su evidencia y su versión.»

Y `docs/50_ROADMAP.md` lo pide con número: `FEP-01` da 180 de 203 ligandos *declarados* pero
sólo **39 resueltos (19 %)**; 142 quedan en multiestado. El siguiente paso que el roadmap
escribe es «un modelo energético validado que descarte candidatos fuera de 2-3 kcal/mol
(−RT ln p)».

Ya tienes la mitad: usas `rdMolStandardize.TautomerEnumerator` en `chem/ionizacion.py:452` y
en `chem/declaracion_tautomeros.py:64`. Falta el árbitro.

### Hueco 2 — El receptor no se protona dentro de la app

Lees PQR, no lo generas. Eso deja `FEP-02` (41 % de receptores cribados) dependiendo de que
el usuario traiga el fichero. Protonar a un pH dado, con pKa por residuo, es paso estándar en
cualquier pipeline estructural serio y hoy está fuera de MolDesign.

### Hueco 3 — No hay un estandarizador de estructuras de entrada

Usas piezas de `rdMolStandardize` (uncharger, enumerador de tautómeros) pero no hay un paso
único y versionado de estandarización de la molécula que entra. En el campo eso es tan
estándar como un lockfile.

### Hueco 4 — No hay diagrama 2D de interacciones… salvo que sí lo tienes

ProLIF 2.1.0 **ya trae `LigNetwork`** (`prolif/plotting/network/`), que dibuja exactamente el
diagrama ligando–residuos. Está en el árbol, pagado y sin usar. Ver §3 y §6.

### Hueco 5 — El cribado masivo no tiene dónde guardarse

Tienes `backend/services/cohort/` y una auditoría de batch de diciembre, pero ninguna base de
resultados de docking con filtrado. En el campo eso lo resuelve una herramienta concreta.

### Hueco 6 — El generador de análogos es propio y el de novo lo diste por fallido

`docs/50_ROADMAP.md` sella MolFlex como «el generador no visita la región correcta, cartera
agotada». `backend/services/chemistry/analog_generator.py` es tuyo. Hay un estándar del campo
para esto que no estás usando.

### Lo que el roadmap prohíbe y por tanto no te propongo

«Competir en benchmark de pose contra DiffDock / Boltz / Chai — con una GTX 1660 y un
servidor de 4 núcleos sin GPU, no va a ocurrir» (§8). Lo respeto: nada de lo que recomiendo
primero necesita GPU. Y §11.1 ya evaluó los potenciales interatómicos aprendidos con tres
bloqueadores; vuelvo sobre eso en §6, porque uno de los candidatos cambia el cálculo.

---

## 3. Los candidatos, por área

Marco con ⭐ los que llegan a la lista final y con 🚫 los que descarto.

### A. Preparación de estructura

| Proyecto | Qué hace y qué te suma | Licencia (leída de) | Vivo | Cómo entra | Trabajo | Offline Win+Linux |
|---|---|---|---|---|---|---|
| ⭐ **PDB2PQR** | Protona el receptor a un pH dado y escribe PQR. Cierra el hueco 2: hoy sólo lees lo que otro generó | **BSD-3-Clause**, `LICENSE.md` del repo | v3.8.0, 24 oct 2026; commits el 31 dic 2026 | Wheel PyPI, **Python puro**, `>=3.10` | 2-3 días con la integración y el informe | Sí. Sólo sale a la red si le pasas un **ID** del PDB en vez de un fichero |
| ⭐ **PROPKA 3** | pKa por residuo. Dependencia dura de PDB2PQR | **LGPL-2.1**, `LICENSE` del repo | v3.5.1, 2 ene 2024; master con commits al 31 dic 2026 | Wheel PyPI, Python puro | Va incluido con PDB2PQR | Sí. **Su master ya depende de `gemmi`, que tú ya embebes** |
| **Reduce** | Coloca hidrógenos y resuelve flips de Asn/Gln/His | **Apache-2.0** — *relicenciado en septiembre de 2026* desde los términos restrictivos de Duke | Versión 4.17, oct 2026; sin releases en GitHub | Build C++ propio (CMake) | 2-3 días por el build en dos SO | Sí, pero lo compilas tú. Su `NOTICE` dice que `libpdb/` deriva de código de UC Regents con términos propios: **no leídos, sin confirmar** |
| **molscrub** (antes Scrubber, del mismo laboratorio que Meeko) | Preparación del ligando para docking: protonación, tautómeros, 3D | **GPL-3.0**, `LICENSE` del repo | 0.3.2, 23 oct 2026; commits el 24 dic 2026 | PyPI `molscrub`, Python puro | 1 día como CLI | Sí, **pero sólo como proceso separado** |
| **biotite** | E/S de estructuras y análisis, alternativa permisiva amplia | **BSD-3-Clause**, `LICENSE.rst` | v2.0.0, 18 oct 2026 | Wheel PyPI con Cython | — | ⚠️ **2.0.0 exige Python ≥3.12**. La última con 3.11 es la 1.6.0 (23 ene 2026), y mete ~42 MB por wheel porque lleva el CCD dentro |
| **pdb-tools** | 30 utilidades pequeñas de PDB, sin ninguna dependencia | **Apache-2.0**, `LICENSE` | 2.7.3 en PyPI, 24 dic 2026 | Wheel PyPI, **cero dependencias** | Horas | Sí |
| 🚫 **CREST** | Muestreo de confórmeros, **protómeros y tautómeros** con GFN-xTB incorporado. Sobre el papel es exactamente tu hueco 1 | **LGPL-3.0-or-later**, `COPYING.LESSER` | v3.1.0, 22 dic 2026 | Binarios Linux y macOS, o build Fortran | — | **Aquí muere: no hay build oficial de Windows.** El feedstock de conda-forge lleva `skip: true # [win]` y la documentación no menciona Windows ni WSL |
| 🚫 **ProDy en Linux** | Ya lo tienes pero sólo en Windows | **MIT**, `LICENSE.rst` | 2.6.1 en PyPI, 19 ago 2025 | ⚠️ Su único wheel de 2.6.1 es **cp312 manylinux**. No hay cp311 ni Windows: tendrías que compilarlo | — | Por eso está marcado `win32` en tu lock, supongo |

**Sobre CREST**: duele descartarlo. `--tautomerize`, `--protonate` y `--deprotonate` hacen
literalmente lo que `FEP-01` necesita, con ventana de energía, y desde la versión 3.0 ya no
necesita el binario de xtb aparte porque lleva las librerías dentro. Si algún día aceptas una
ruta sólo-Linux para la cartera H, vuelve a él el primero.

### B. Docking y scoring

| Proyecto | Qué te suma | Licencia (leída de) | Vivo | Cómo entra | Offline Win+Linux |
|---|---|---|---|---|---|
| ⭐ **Ringtail** (mismo laboratorio que Meeko y Vina) | Base SQLite de resultados de docking con filtrado; cada ronda de filtros queda como una vista. Cierra el hueco 5 | **LGPL-2.1**, `LICENSE` del repo | v2.3.4, 19 ago 2026; commits el 22 dic 2026 | Wheel PyPI de 0,11 MB, Python puro, 3.9–3.11 | Lee `.pdbqt` de Vina con `--mode vina` **y acepta la salida como cadena en memoria, sin tocar disco**. ⚠️ `chemicalite` es sólo-conda; comprueba si tu caso la necesita |
| **QuickVina 2 / QuickVina-W** | Fork de Vina 1.1.2, hasta ~20x más rápido a exhaustiveness 8 según su README, **100 % CPU**. QuickVina-W añade blind docking | **Apache-2.0**, verificado en `LICENSE` **y en las cabeceras de `src/main/main.cpp`** | ⚠️ Último commit nov 2022, sin releases | Build C++ con Boost | Sí. Es la única mejora de motor real para tu servidor de 4 núcleos sin GPU |
| **SCORCH** | Rescoring de consenso (XGBoost + red + random forest) sobre descriptores Binana+ECIF, toma `.pdbqt` directo | **MIT**, `LICENSE.txt` | Último commit nov 2022 | Importable desde Python, devuelve DataFrame | Antes de embeber: **el tamaño de sus modelos y la licencia del Binana 1.3 que vendoriza no se confirmaron** |
| **ODDT** | RFScore, NNScore, PLECscore; backend RDKit, así evitas Open Babel | **BSD-3-Clause**, `LICENSE` | ⚠️ Última en PyPI: **0.7, de diciembre de 2019**; su master ya exige ≥3.12 | — | ⚠️ **Sus funciones de rescoring no sirven tal cual**: no descargan pesos, entrenan desde un PDBbind local de varios GB. 3.11 cae justo en el hueco entre la 0.7 y el master |
| 🚫 **AutoDock-GPU** | Docking en GPU, con binario Windows y Linux | **GPL-2.0**, `LICENSE` | v1.6, nov 2024; push ago 2026 | Proceso separado obligatorio | Es GPL sin excepción de enlace. Y su ventaja es GPU |
| 🚫 **gnina** | Scoring con CNN | GPL de facto: su README dice que la GPL «viene de usar OpenBabel» y que para usarlo sólo bajo Apache «hay que quitar toda referencia a OpenBabel del código» | v1.3.3, jun 2026; commits dic 2026 | Binario Linux de **~2,06 GB** | Su propia documentación: el CNN en cada paso del docking es **1000 veces más lento** en el camino sin acelerar. Con tu hardware, no |
| 🚫 **smina** | Fork de Vina para scoring y minimización | Doble: el repo tiene `LICENSE.APACHE` **y** `LICENSE.GNU` (GPL-2.0), y depende de OpenBabel. Trátalo como GPL | ⚠️ Último push **noviembre de 2018** | — | Muerto |
| 🚫 **Uni-Dock** | Vina acelerado en GPU | **Apache-2.0**, y su README avisa de que antes del 10 de marzo de 2025 el directorio `unidock/` era LGPL-3 | 1.2.0, jun 2026 | conda-forge con `skip: true # [not linux]` y CUDA obligatorio | Tu GTX 1660 sí entra por capacidad de cómputo (7.5), pero es sólo-Linux-con-GPU y el servidor no la tiene |
| 🚫 **DeepRMSD+Vina** | — | **Sin fichero de licencia**, en ninguna rama | — | — | Sin licencia es «todos los derechos reservados». No se puede embeber ni redistribuir |

**Un apunte barato que no necesita integrar nada**: Vina 1.2.x ya trae la función de scoring
**Vinardo** dentro (`--scoring vinardo`), Apache-2.0, sin pesos ni dependencias. Tu árbol sólo
la menciona en dos documentos de auditoría, como advertencia sobre aguas desplazables. Como
segunda función de puntuación para comparar, cuesta cero.

**Otro apunte**: `vina` como módulo de Python **no tiene wheel de Windows** en PyPI, para
ninguna versión, y conda-forge lleva `skip: true # [win]`. No te afecta: tu código invoca
`tools/vina/vina.exe` por subproceso (`backend/services/docking/vina_service.py`). Mantenlo
así.

### C. Visualización y edición

| Proyecto | Qué te suma | Licencia (leída de) | Vivo | Veredicto |
|---|---|---|---|---|
| ⭐ **LigNetwork, de ProLIF — ya lo tienes** | Diagrama 2D ligando–residuos. Está en `prolif/plotting/network/` de tu 2.1.0 | **Apache-2.0**, `LICENSE` de ProLIF | ProLIF 2.2.3 es de oct 2026; tú estás en 2.1.0 | ⚠️ Su `network.html` carga `vis-network` desde **unpkg por CDN**: hay que vendorizar una copia local (npm `vis-network`, `Apache-2.0 OR MIT`). Media tarde |
| **PandaMap** | Diagrama 2D de interacciones estilo LigPlot, con wheels para Windows y Linux | **MIT**, `LICENSE` | v4.18.0, 29 dic 2026 | Deps ligeras (numpy, matplotlib, biopython, pillow), sin RDKit ni torch. ⚠️ Va de v4.16 a v4.18 en una semana: fija la versión |
| **Ruta propia con RDKit** | ~200 líneas sobre `MolDraw2DSVG` con átomos dummy, alimentado por los contactos que ProLIF ya calcula | BSD-3 (RDKit, ya embebido) | — | Cero dependencias, cero riesgo. Es lo que yo haría si LigNetwork no te convence |
| **@rdkit/rdkit**, **pdbe-molstar**, **smiles-drawer** (npm) | MinimalLib WASM en el navegador; envoltorio de Mol\* con vista del entorno del ligando | BSD-3 / Apache-2.0 / MIT | nov–dic 2026 | Los tres empaquetan limpio en Next.js |
| 🚫 **PLIP** | Perfil de interacciones de referencia del campo, con salida XML | **GPL-2.0-only**, `LICENSE.txt` y `pyproject.toml` | v3.0.2, 16 dic 2026 | Sólo como CLI en proceso separado. Y ya tienes ProLIF, que hace lo mismo bajo Apache-2.0 |
| 🚫 **TMAP + Faerun** | Mapas de espacio químico | TMAP se declara MIT, **pero vendoriza y enlaza estáticamente OGDF, que es GPL-2.0/3.0** con una excepción de enlace que no te cubre | Sin tags; último commit jun 2026 | Además no hay wheel cp311 (el último es cp310, de 2022) y su README dice que en Windows funciona «vía WSL». Para espacio químico usa UMAP o t-SNE con el scikit-learn que ya tienes y píntalo con Three.js |

### D. Quimioinformática y análisis

| Proyecto | Qué te suma | Licencia (leída de) | Vivo | Cómo entra |
|---|---|---|---|---|
| ⭐ **chembl_structure_pipeline** | El estandarizador que te falta: `standardize_mol`, `get_parent_mol`, `checker`. Es el de ChEMBL, escrito por Greg Landrum (el de RDKit) y el EBI | **MIT**, `LICENSE` del repo | 1.2.4, 24 nov 2025 | **Wheel de 0,02 MB**, Python puro, sólo pide RDKit. Horas de trabajo |
| ⭐ **CReM** | Generación de análogos por fragmentos con contexto: `mutate_mol`, `grow_mol`, `link_mols`. Reemplaza tu `analog_generator.py` | **BSD-3-Clause**, `LICENSE.txt` | v0.3.2, 17 sep 2026; commits el 13 dic 2026 | Wheel PyPI de 0,12 MB, sin GPU, offline total. ⚠️ **Sus bases de fragmentos publicadas (de 159 MB a 11,7 GB) no declaran licencia** — construye la tuya con `cremdb_create` desde tus propios SMILES y el problema desaparece |
| **useful_rdkit_utils** | Filtros REOS, detección de sistemas de anillos raros, utilidades de higiene | **MIT**, `LICENSE` | 2.0.3, 6 dic 2026; commits el 23 dic 2026 | Wheel de 0,05 MB, `>=3.11`. Lleva `chembl_ring_systems.csv` (3,8 MB) derivado de ChEMBL, sin licencia de datos separada |
| **PoseCheck** | Clashes estéricos, energía de tensión y perfil de interacciones. Complementa a PoseBusters, no lo sustituye | **MIT**, `LICENSE` | ⚠️ Un solo release (v1.3.1, ago 2024); último commit nov 2024 | Wheel de 0,03 MB; usa la API de ProLIF 2.x, compatible con tu 2.1.0. ⚠️ El **repo** trae `bin/smina.static` (GPL-2.0), pero **el wheel de PyPI no lo incluye** y el camino de clashes/strain no lo toca |
| **safe-mol** | Notación SAFE para diseño con restricciones (decoración de scaffold, diseño de linkers), **sin necesitar el modelo** | **Apache-2.0** el código; `DATA_LICENSE` dice CC BY 4.0 para los datos | 0.2.1, 3 sep 2026 | Wheel de 0,07 MB; `torch` sólo en el extra `[model]`. Los pesos de SAFE-GPT son 349 MB bajo apache-2.0 y puedes saltártelos |
| **mmpdb** | Matched molecular pairs sobre tus propias series | **BSD-3-Clause**, `LICENSE.txt` (Roche + GSK) | Commits oct 2026 | Wheel PyPI, `>=3.10`. Encaja con `FEP-03` (reconstruir la cohorte congenérica) |
| **SA_Score de RDKit** | Accesibilidad sintética de Ertl–Schuffenhauer | BSD-3, ya embebido | — | Está en `Contrib/SA_Score`. **Comprueba en local que tu wheel lo trae** |
| **SCScore** | Complejidad sintética | **MIT**, `LICENSE` | ⚠️ Último commit feb 2018 | Vendorizas 2 ficheros y sólo pide numpy. Sus pesos (6-9 MB) se entrenaron sobre **Reaxys**, que es propietario: sin licencia de datos separada |
| 🚫 **Datamol / molfeat** | Comodidades sobre RDKit y featurizers | Apache-2.0 (molfeat: «Apache-2.0 AND MIT») | 0.13.0 y 1.0.0, sep 2026 | Licencia limpia pero **molfeat trae `torch>=2.5` como dependencia base** y Datamol arrastra `gcsfs`, `s3fs`, `nglview`: cientos de MB de cosas que no usarías |
| 🚫 **MolVS** | Estandarización | MIT | Último commit 2019 | **Redundante**: tu RDKit ya trae `rdMolStandardize`, que es el port C++ de MolVS, y ya lo usas en `chem/ionizacion.py` |
| 🚫 **REINVENT 4** | Generación de novo con RL | **Apache-2.0**, y los priors en Zenodo también | v4.9, 6 nov 2026 | **No está en PyPI**; pin exacto `torch==2.13.0` y `pandas>=3,<4` (choca con tu stack); 534,6 MB de priors; clasificadores de SO sólo macOS y Linux. Tu roadmap ya selló MolFlex como fracaso: esto no es el arreglo barato |
| 🚫 **RAscore** | Accesibilidad sintética con red | MIT | Último commit ago 2021 | **Roto en 3.11**: sus modelos están pickleados contra scikit-learn 0.22.1, xgboost 1.0.2 y tensorflow-gpu 2.5.0 |
| 🚫 **SYBA** | Accesibilidad sintética bayesiana | **GPL-3.0**, `LICENSE` | Último commit ene 2021 | GPL, no está en PyPI, y sus datos van por Git-LFS (141 MB) |

### E. Datos locales y formatos

| Fuente | Qué te suma | Licencia | Tamaño | Veredicto |
|---|---|---|---|---|
| **Volcado SQLite de ChEMBL** | Bioactividad offline para contexto y controles | **CC BY-SA 3.0** — leído en `chembl.github.io/public-popular-chemistry-databases-and`, que dice que «se decidieron por una licencia CC-BY-SA para ChEMBL», con atribución y share-alike. La página de descargas no la declara | ChEMBL 37 (mayo 2026); **el tamaño del SQLite no lo publica la página de descargas: sin confirmar** | El share-alike es la pega: si redistribuyes la base, no puedes restringir la redistribución aguas abajo. Compatible con entregarla **aparte** del instalador, no fundida en él |
| **Chemical Component Dictionary del PDB** | Plantillas de ligandos; tu `backend/data/meeko_templates/` sugiere que lo necesitas | **Sin confirmar** — biotite redistribuye `components.bcif` (66,4 MB) y su licencia de datos no se verificó | 66,4 MB en formato binario | Verifica antes de embeber |
| **Modelos ONNX de AiZynthFinder** | Rutas de síntesis retrosintética en CPU | Código **MIT**; los modelos en Zenodo 7797465 bajo **CC BY 4.0** | ~130 MB en total (`uspto_model.onnx` 91,5 MB) | Limpio de licencia. ⚠️ Pin `numpy<2.0.0`: entorno aparte o proceso separado |
| **Indigo** (de EPAM, los mismos de Ketcher) | Conversión de formatos químicos bajo Apache, para reducir tu dependencia de Open Babel | **Apache-2.0**, `LICENSE` | `epam.indigo` 1.49.0, 16 nov 2026, con wheels **win_amd64** y manylinux | La lista exacta de formatos **no se confirmó**. Es el sustituto de obabel más cercano con licencia compatible |
| **ASE** | E/S de formatos cuánticos (extxyz, CIF, Gaussian, ORCA), encaja con xTB | **LGPL-2.1-or-later** — leída de los metadatos de PyPI, **no del `LICENSE` del repo en GitLab** | 3.30.0, 27 nov 2026, Python puro, `>=3.11` | Documento de relinking |

**Dónde sí puede morir Open Babel**: RDKit y gemmi juntos ya cubren casi todo lo que usas de
`obabel`. Lo que de verdad falta es un **escritor de Mol2**, mmCIF de molécula pequeña y E/S
de logs cuánticos. Indigo (Apache-2.0) cubre los dos primeros; ASE (LGPL-2.1+) el tercero. Si
cerraras ese hueco, desaparecería la obligación GPL-2.0 del árbol **y con ella el bloqueo que
`docs/50_ROADMAP.md:265` pone a cambiar la licencia del código**. Es el único candidato de
toda la lista con esa consecuencia.

### F. Calidad y reproducibilidad (la cartera H)

Este bloque es el que peor sale, y conviene decirlo claro antes de la tabla: **el stack FEP de
referencia del campo no entra en un CPython 3.11 embebido desde PyPI.** Todo el núcleo de
OpenFF saltó a `requires_python >=3.12` el 20 de noviembre de 2026.

| Proyecto | Licencia (leída de) | ¿Entra en tu 3.11, Windows y Linux, sólo con wheels? |
|---|---|---|
| **alchemlyb** | **BSD-3-Clause**, `LICENSE` | ✅ Sí. 2.5.0 (22 oct 2025), `py3-none-any`, `>=3.11`, sin pesos, sin GPU. **El encaje más limpio de los trece** |
| **cinnabar** | **MIT**, `LICENSE` | ✅ Sí. 0.6.1.post1 (2 dic 2026), `>=3.10`. Gráficos y estadística de FEP |
| **lomap2** | MIT (texto de permiso MIT con © Mobley Lab), `LICENSE.txt` | ✅ Sí. 3.3.0.post1 (2 dic 2026), `>=3.11`. ⚠️ **No instales `lomap` a secas**: en PyPI es otro proyecto, GPL, de 2015 |
| **kartograf** | **MIT**, `LICENSE` | ✅ Sí, fijando `gufe==1.13.1.post1` a mano para que no arrastre `openff-interchange` |
| **openmmtools** | **MIT**, `LICENSE` | ✅ Sí, fijando `mdtraj==1.11.1.post2`. ⚠️ **mdtraj es LGPL-2.1-or-later** → documento de relinking |
| **openmmforcefields** | **MIT** el código | ⚠️ PyPI sólo tiene 0.15.1 y **sólo sdist**. Y redistribuye 55 MB de parámetros CHARMM36 y AMBER **con un único fichero de licencia, el MIT del código**: los términos de MacKerell **no se confirmaron**. Riesgo de redistribución |
| **openff-forcefields** (los ficheros `.offxml`) | **CC-BY-4.0** — y sí, **distinta del MIT del toolkit** | ⚠️ Su única release en PyPI exige ≥3.12. Pero CC-BY-4.0 permite redistribuir con atribución: puedes **vendorizar los 4,36 MB de `.offxml`** y leerlos con `openff-toolkit 0.18.0` (26 feb 2026), la última que admite 3.11 |
| 🚫 **OpenFE** | **MIT**, `LICENSE` | ❌ **No.** Tres bloqueos independientes en 3.11, y su dependencia `omsf-ambertools` declara en PyPI `GPL-3.0-or-later AND LGPL-3.0-or-later AND BSD-3-Clause AND MIT` **sin wheel de Windows**. ⚠️ Además `pip install openfe` instala **otro proyecto distinto**: el de OpenFreeEnergy se llama `openfe-pypi` |
| 🚫 **espaloma** | **MIT**, `LICENSE` | ❌ No está en PyPI, sólo conda-forge, y exige DGL, que dejó de publicar en PyPI en mayo de 2024 |
| 🚫 **Perses** | **MIT**, `LICENSE` | ❌ Sólo conda-forge, sin commits desde noviembre de 2024. El `perses` de PyPI es otro proyecto |
| 🚫 **psi4** | LGPL-3.0-or-later (`COPYING.LESSER`) | ❌ No está en PyPI. Y DFT completo en 4 núcleos son horas por conjunto de tautómeros |
| ⚠️ **pmx** | **Contradicción**: el `LICENSE` de ambas ramas es LGPL-3 literal y `develop/setup.py` dice `LGPL-3.0`, pero `master/setup.py` dice `GPL 3` y **PyPI publica `GPL 3`** | ❌ En PyPI sólo está la v2.0, de Python 2. Si alguna vez lo quieres, **pide confirmación escrita de la licencia al deGrootLab antes de enviar nada** |

### G. El motor de energía para los tautómeros

Aquí está la respuesta al hueco 1, y es mejor de lo que esperaba.

| Opción | Licencia del código | Licencia y tamaño de los **pesos** | 3.11 + Win + Linux desde PyPI | CPU |
|---|---|---|---|---|
| ⭐ **Auto3D** | **MIT**, `LICENSE`; su README dice «MIT — see LICENSE» | Sin pesos propios: usa los de `aimnet` | ✅ v4.0.0 (16 dic 2026), `py3-none-any`, `>=3.11`, dependencias 100 % PyPI | ✅ |
| ⭐ **AIMNet2** (paquete `aimnet`) | **MIT**, `LICENSE`: «Copyright (c) 2024, Roman Zubatyuk». Verificado: sin cláusula de uso no comercial | ~8,8 MB por miembro del ensemble, ~35 MB en total, con sha256 en `model_registry.yaml`. ⚠️ **Se descargan de un bucket de Google Cloud, no del repo, y el MIT no menciona los pesos: su licencia no está declarada por separado** | ✅ v0.2.6 (4 nov 2026), `py3-none-any`, `>=3.11`. ⚠️ Arrastra `warp-lang` (Apache-2.0) y suma ~150 MB al runtime | ✅ Su documentación: «Fast inference on both CPU and GPU» |
| **Egret-1** (de Rowan) | **MIT** | ✅ **MIT explícito en el README**: «three general-purpose models, released under the MIT license». `EGRET_1.model` 23,4 MB; `EGRET_1S` 3,9 MB | Se cargan con `mace-torch` (MIT, `py3-none-any`, `>=3.11`) | ✅ Buen segundo motor para cruzar resultados |
| **pyscf** | **Apache-2.0**, `LICENSE` | Sin pesos | ✅ 2.15.1 (17 nov 2026) con wheel **win_amd64 (75,1 MB)** y manylinux | Minutos por punto en 4 núcleos. Úsalo sólo para re-puntuar en DFT el puñado que quede dentro de la ventana |
| 🚫 **MACE-OFF / MACE-OMOL** | Código MIT | 🚨 **Pesos bajo Academic Software Licence: NO COMERCIAL.** El propio repo: «you are free to use them for academic purpose, but not for commercial purposes», y el código de MACE dice que la ASL «se basa en la GPL pero no permite uso comercial» | — | **Prohibido con tu `COMMERCIAL-LICENSE.md`.** Si usas `mace-torch`, llama siempre a `mace_off(model=<ruta local>)` o te bajarás pesos ASL sin querer |
| 🚫 **TorchANI** | **MIT**, `LICENSE` | ⚠️ TorchANI 2.x descarga los pesos de `roitberg-group/torchani_model_zoo`, que **no tiene fichero LICENSE**. Los antiguos `aiqm/ani-model-zoo` sí eran MIT | ✅ 2.17.0 (18 dic 2026) | Viable, pero la licencia de los pesos no está confirmada |
| 🚫 **tblite** | **LGPL-3.0-or-later** | Parámetros dentro del wheel | ❌ cp311 sólo macOS y Linux: **ningún `win_amd64`** | Sería ideal por precisión y coste. Lo mata Windows |
| 🚫 **orb-models** | Apache-2.0 | Apache-2.0 | ❌ `>=3.12`, y está orientado a materiales | — |

---

## 4. Veredicto de licencia, resumido

| Entra en proceso, sin trámite | Al documento de relinking | Sólo proceso separado | Prohibido |
|---|---|---|---|
| PDB2PQR (BSD-3) · chembl_structure_pipeline (MIT) · CReM (BSD-3) · Auto3D (MIT) · AIMNet2 (MIT) · Egret-1 (MIT, pesos MIT) · useful_rdkit_utils (MIT) · PoseCheck (MIT) · safe-mol (Apache-2.0) · mmpdb (BSD-3) · pdb-tools (Apache-2.0) · alchemlyb (BSD-3) · cinnabar (MIT) · lomap2 (MIT) · kartograf (MIT) · openmmtools (MIT) · pyscf (Apache-2.0) · Indigo (Apache-2.0) · QuickVina (Apache-2.0) · SCORCH (MIT) · ODDT (BSD-3) · Reduce (Apache-2.0 desde sept 2026) | PROPKA 3 (LGPL-2.1) · Ringtail (LGPL-2.1) · mdtraj (LGPL-2.1+) · ASE (LGPL-2.1+) · tblite (LGPL-3) · CREST (LGPL-3) | molscrub (GPL-3) · PLIP (GPL-2) · AutoDock-GPU (GPL-2) · smina (GPL-2) · gnina (GPL de facto) · SYBA (GPL-3) | **MACE-OFF y MACE-OMOL** (pesos ASL, no comercial) · **DeepRMSD** (sin licencia) · **TMAP** (GPL por OGDF enlazado) · **TorchANI 2.x** (pesos sin licencia declarada) |

Sobre la Store de Microsoft: nada de lo que recomiendo primero añade patentes problemáticas.
Apache-2.0 trae concesión expresa de patentes, que te favorece. Los dos puntos que sí mirar
antes de enviar son los que ya tienes abiertos: `rpc-websockets` LGPL-3.0-only dentro del
bundle JS minificado (hallazgo A7), y la oferta escrita de tres años para el fuente de
Open Babel (hallazgo A8). Ninguno nace de este documento.

---

## 5. Qué dejaría fuera, y por qué

- **Todo lo que pida GPU.** Uni-Dock, gnina, AutoDock-GPU, Boltz. Tu roadmap ya lo prohíbe en
  §8 y tu hardware lo confirma. Boltz es MIT hasta en los pesos, y aun así son 6,2 GB contra
  una 1660 de 6 GB.
- **OpenFE y el stack FEP de referencia.** No por licencia, sino por Python: 3.12 mínimo y una
  dependencia GPL sin wheel de Windows. Lo que sí puedes tomar hoy es la periferia:
  alchemlyb, cinnabar, lomap2, kartograf.
- **Lo que ya tienes en otra forma.** MolVS (lo cubre `rdMolStandardize`), PLIP (lo cubre
  ProLIF), un diagrama 2D de pago (lo cubre LigNetwork).
- **Lo que está muerto o roto en 3.11.** smina (2018), RAscore, SYBA, ODDT (su 0.7 es de 2019
  y su master pide 3.12), molplotly (levanta un servidor Dash dentro de una app offline).
- **Las bases de fragmentos y datasets sin licencia declarada.** Las de CReM, los pesos de
  SCScore derivados de Reaxys, el `components.bcif` de biotite. En todos esos casos hay una
  salida: construye tus propios datos desde fuentes cuya licencia sí conozcas.
- **MACE-OFF**, por mucho que sea el potencial orgánico de moda. Los pesos son no comerciales
  y tú vendes licencias comerciales.

---

## 6. Los cinco que haría primero

### 1. Auto3D + AIMNet2 — el árbitro de tautómeros que te falta

Es el único candidato que cierra el hueco número uno del proyecto, y lo cierra con la frase
exacta que tu propio código pide. `auto3d tautomers` «enumera y ordena tautómeros estables»;
cada confórmero sale con `E_rel(kcal/mol)` relativo al mejor, que es justo la ventana de 2-3
kcal/mol que `docs/50_ROADMAP.md` especifica. Todo MIT, todo `py3-none-any`, Python ≥3.11,
Windows y Linux, CPU, y unos 35 MB de pesos que puedes pre-sembrar con sus sha256 para no
salir a la red. Entra como la «capa aparte, con su evidencia y su versión» que
`backend/chem/declaracion_tautomeros.py:31` tiene reservada.

Dos cosas que mirar antes: `warp-lang` suma unos 150 MB al runtime, y la licencia de los pesos
no está declarada aparte del MIT del repositorio, porque se descargan de un bucket de Google
Cloud. La prueba barata: corre los 142 ligandos multiestado de `FEP-01` y mira cuántos quedan
resueltos dentro de la ventana. Si no sube el 19 %, se cierra sin haber integrado nada.

### 2. LigNetwork de ProLIF — ya está pagado y sin usar

Media tarde de trabajo: vendorizar `vis-network` (`Apache-2.0 OR MIT`) y parchear el `<script>`
de unpkg que trae `prolif/plotting/network/network.html`. A cambio, el diagrama 2D de
interacciones que hoy no tienes, sin una sola dependencia nueva y sin tocar la licencia. Es el
mejor retorno por hora de toda la lista.

### 3. chembl_structure_pipeline — el estandarizador

Un wheel de 20 KB, MIT, escrito por el autor de RDKit y el EBI, que sólo pide el RDKit que ya
embebes. Te da un paso de estandarización único y versionado para todo lo que entra, que hoy
está repartido en piezas sueltas de `rdMolStandardize`. Horas de trabajo y cierra el hueco 3.

### 4. PDB2PQR + PROPKA — protonar el receptor dentro de la app

BSD-3 y LGPL-2.1, Python puro, y PROPKA ya depende de gemmi, que tú embebes. Hoy
`lector_pqr.py` lee PQR pero nadie puede generarlo sin salir de MolDesign; con esto el pH y el
pKa por residuo entran en el informe de preparación. Sirve directo a `FEP-02`, el 41 % de
receptores cribados. Dos o tres días con la integración y el informe; PROPKA va al documento de
relinking.

### 5. CReM — análogos de verdad

BSD-3, wheel de 0,12 MB, sin GPU, offline total, y mantenido (commits el 13 de diciembre).
`mutate_mol`, `grow_mol` y `link_mols` con radio de contexto es lo que tu
`analog_generator.py` debería estar haciendo. Construye tu propia base con
`cremdb_create -i tus.smi -o fragments.db` y evitas por completo el problema de licencia de sus
bases publicadas, que no la declaran.

### Justo detrás

**Ringtail** por su CLI, si vas a hacer cribado masivo (cierra el hueco 5, y como proceso
separado te ahorras el debate LGPL). **useful_rdkit_utils** por los filtros REOS, que son
cuatro líneas. **Vinardo** como segunda función de puntuación, que cuesta cero porque ya está
dentro de tu Vina. Y **Indigo**, que es pequeño en esfuerzo y grande en consecuencia: es el
camino para que Open Babel salga del árbol y con él el bloqueo que tu roadmap le pone a
cambiar la licencia del código.

---

## 7. Lo que no pude confirmar

Lo digo porque un documento como éste se lee meses después y conviene saber dónde no apoyarse.

- La licencia de los **pesos de AIMNet2** por separado del MIT del repositorio.
- La licencia de las **bases de fragmentos de CReM** (la web sólo lleva un «© Pavel
  Polishchuk 2010-2024» a pie de página).
- Los términos de **CHARMM36** que `openmmforcefields` redistribuye con sólo el MIT del código.
- La licencia del **Chemical Component Dictionary** que biotite empaqueta, y la de la
  librería InChI que RDKit trae dentro.
- El tamaño del volcado **SQLite de ChEMBL**; su licencia la leí en una página del propio
  ChEMBL, no en la de descargas.
- El tamaño de los modelos de **SCORCH** y la licencia del **Binana 1.3** que vendoriza.
- Los términos de `libpdb/LICENSE.txt` (UC Regents) dentro de **Reduce**.
- La contradicción LGPL-3 contra «GPL 3» de **pmx**, que necesita confirmación del autor.
- Si tu wheel de RDKit trae `Contrib/SA_Score`: compruébalo en local con
  `python -c "from rdkit.Chem import RDConfig; import os; print(os.listdir(RDConfig.RDContribDir))"`.
- La lista exacta de formatos de **Indigo**, **chemfiles** y **ASE**.

Ninguna de las cinco recomendaciones principales depende de un punto sin confirmar, salvo el
de los pesos de AIMNet2, que es el primero de la lista y conviene resolver con el autor antes
de enviar.

---

## 8. La prueba barata de la recomendación 1

Nada de esto se midió. La primera recomendación tiene una prueba que la cierra o la abre sin
integrar nada: en un entorno aparte, sin tocar `requirements-embed.lock.txt`,
`pip install Auto3D aimnet` (ambos MIT, `py3-none-any`) más los ~35 MB de pesos, y correr los
142 ligandos multiestado de `FEP-01` para contar cuántos quedan dentro de la ventana de 2-3
kcal/mol. Si no sube el 19 % de `FEP-01`, se cierra ahí.

Si se retoma, entra por donde toca: como capa aparte con su propio prerregistro y su gate,
según la regla de `50_ROADMAP.md` §9, y declarando antes el MDE. Estas líneas son una
propuesta de experimento, no un resultado.
