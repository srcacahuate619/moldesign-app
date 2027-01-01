# 104 — Proyectos abiertos candidatos a integrarse

Revisión de sólo lectura · 31 de diciembre de 2026 · rama `linux`, commit `2f0f4837`.

Inventario de lo que MolDesign embebe hoy con su licencia, los huecos frente a lo que es
estándar en el campo, y 148 proyectos abiertos evaluados como candidatos, con el veredicto
de licencia de cada uno contra la frontera de copyleft de este repositorio.

Va en dos tandas. La **primera** (§0 a §8, 31 dic 2026) cubre química: preparación, docking,
visualización, quimioinformática, datos y el stack FEP. La **segunda** (§9 a §16, 1 ene 2027)
cubre lo que aquélla dejó fuera: cadena de suministro, bolsillos y aguas, pruebas y
reproducibilidad, y el asistente local. Los cinco primeros de cada tanda están en §6 y §15.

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

---

# Segunda tanda — 88 proyectos más

Añadida el 1 de enero de 2027, sobre la misma rama y el mismo commit de referencia.

La primera tanda se quedó en la química: preparación, docking, visualización, quimioinformática,
datos y el stack FEP. Esta segunda entra en cuatro áreas que aquélla dejó fuera, y que importan
porque son justo donde vive la tesis del producto —ser auditable— y donde la auditoría del 23 de
diciembre dejó hallazgos abiertos.

Ninguno de estos 88 proyectos aparece en la primera tanda. Reparto, contando lo que se nombra en
las tablas de abajo: 24 de cadena de suministro, 23 de bolsillos, aguas y plegado, 19 de pruebas y
reproducibilidad, y 22 del asistente local y el empaquetado.

Se verificaron además, sin darles fila propia por no aportar nada nuevo sobre lo ya tabulado:
`openff-packmol` (MIT, pero pinea `packmol<100`, que excluye el packmol actual de PyPI),
`openmm-setup` (MIT), `libmolgrid` (Apache-2.0), WATsite3 (sólo imagen Docker, sin repositorio del
que leer licencia), `3D-RISM-CUDA` (MIT, exige CUDA), `sqlite-vss` (MIT, su propio README lo declara
sustituido por sqlite-vec y no tiene wheel de Windows), `rank_bm25` (Apache-2.0, sin release desde
febrero de 2022), `openapi-core` (BSD-3-Clause), `prance` (MIT en el fichero, `MITNFA` en PyPI),
`pytest-benchmark` (BSD-2-Clause) y `papermill` (BSD-3-Clause).

## 9. Una distinción que cambia el criterio: lo que no viaja no contagia

La frontera de copyleft de §0 se aplica a **lo que se distribuye**. Una herramienta que sólo corre
en CI o en la máquina del desarrollador, y que nunca entra al instalador, **no activa obligación
alguna**. No hay que aislarla en un proceso aparte ni publicar nada: basta con no empaquetarla.

Eso abre de golpe tres de las cuatro áreas de esta tanda. De las 24 herramientas de cadena de
suministro, sólo dos no son permisivas —`trufflehog` es AGPL-3.0 y el código de `reuse` es
GPL-3.0-or-later— y **ninguna de las dos se distribuye**, así que ninguna es un problema.

Por eso cada fila de abajo dice si la herramienta **viaja** o es **sólo de CI**.

## 10. El hallazgo que más duele: fpocket es MIT desde 2020

`backend/utils/pocket_detector.py` reimplementa fpocket desde cero, con teselación de Delaunay y
esferas alfa, y su cabecera explica que se hizo «sin copiar código» porque fpocket es GPL.

**Ya no lo es.** El `LICENSE` de `Discngine/fpocket` dice, literal:

> MIT License
>
> Copyright (c) 2020 Peter Schmidtke & Vincent Le Guilloux

Lo comprobé dos veces, de forma independiente, leyendo el fichero del repositorio. Su README lo
repite, y el proyecto está vivo: versión **4.2.4 del 4 de diciembre de 2026**, commits en diciembre.

La razón por la que se escribió esa reimplementación dejó de existir hace seis años. Y el roadmap
mide esa reimplementación en **~8 Å de error mediano** al poner primero el bolsillo correcto
(`docs/50_ROADMAP.md`, MolPocket: «el bolsillo correcto se genera; el ranking no lo pone primero»).

Tres consecuencias, en orden de utilidad inmediata:

1. **fpocket sirve ya como verdad de referencia** para medir de verdad esos 8 Å, sin integrarlo en
   el producto. Es el mismo algoritmo, escrito por sus autores.
2. **Se puede embeber en proceso**, porque MIT no plantea ninguna pega. El único coste es portarlo a
   Windows: el feedstock de conda-forge lleva `skip: true # [win]` y no hay instrucciones de
   Windows. Es C, y la dependencia de netcdf viene del lector de trayectorias de *mdpocket*, no del
   `fpocket` base.
3. Y sobre todo, abre la opción siguiente.

### P2Rank en modo `rescore`: el mayor salto de ranking, reutilizando tus propios bolsillos

El problema medido no es *encontrar* cavidades —Delaunay más esferas alfa las encuentra— sino
**ordenarlas**. Ocho ángstroms es un error de ranking, y eso se arregla cambiando la función de
puntuación, no el detector.

`rdk/p2rank` es un random forest entrenado precisamente para eso, y **no sólo predice: re-puntúa
bolsillos producidos por otros métodos**. Su `prank rescore` acepta salidas de fpocket, ConCavity,
SiteHound, MetaPocket2, LISE, DeepSite y PUResNetV2.0, y su documentación dice que la columna de
probabilidad «is calibrated for rescoring fpocket predictions». Hay además un perfil
`-c rescore_2024` pensado para modelos de AlphaFold, NMR y crio-EM, porque no usa el factor B como
característica.

Lo que lo hace aplicable sin tocar `pocket_detector.py`: su cargador de fpocket lee el PDB de
resultado con grupos HETATM `STP` —que son los centros de esferas alfa— más el subdirectorio
`pockets/` con ficheros `pocket{N}_atm.pdb`. **Ese formato ya lo puedes emitir**, porque tu detector
calcula exactamente esos centros. Un adaptador pequeño y re-puntúas tus propios bolsillos
conservando tu detector y tu «cero dependencias nuevas» del lado Python.

Dos avisos, y el segundo no se ve desde su `LICENSE`:

- **Necesita JVM (Java 17 a 24)**, sin alternativa. Se usa como CLI `prank`, en subproceso.
- **Su bundle lleva JARs GPL-3.0.** Su código propio es MIT («Copyright (c) 2017-2025 Radoslav
  Krivák, David Hoksza, Lukáš Jendele, Petr Škoda and other contributors»), pero su `build.gradle`
  declara `nz.ac.waikato.cms.weka:weka-dev:3.9.6`, cuyo POM en Maven Central lista «GNU General
  Public License 3». También arrastra BioJava y CDK, de familia LGPL. **Como proceso separado no hay
  problema; en proceso, vía JPype o GraalVM, sí lo habría.** Es justo el patrón que ya usas con
  Open Babel.

El propio P2Rank recomienda la combinación `prank fpocket-rescore`, que es fpocket más P2Rank. **Hoy
las dos piezas son viables para tu licencia; cuando escribiste la reimplementación, no lo eran.**

### El resto del área de bolsillos

| Proyecto | Por qué valdría la pena | Licencia (leída de) | Veredicto |
|---|---|---|---|
| **pyKVFinder** | El **único** candidato con wheels cp311 listos para Windows **y** Linux. Técnicamente encaja perfecto | 🚫 **GPL-3.0-or-later**, `pyproject.toml` y `LICENSE` | Sólo subproceso. Duele, porque el empaquetado era el ideal |
| **PUResNetV2.0** | MIT **incluidos los pesos**, que van dentro del wheel de 41 MB: sin descarga externa ni licencia de pesos aparte | **MIT**, `LICENSE.txt` | 🚫 Exige MinkowskiEngine, CUDA 11.7, PyTorch 1.13 y Python 3.10. Inviable en tu embed |
| **DeepPocket** | El patrón correcto: fpocket encuentra, una CNN re-rankea | **MIT**, `LICENSE` | 🚫 Pesos en un OneDrive personal **sin licencia declarada**, y sin commits desde mayo de 2025 |
| **ghecom** | LGPL te serviría con el documento de relinking | **LGPL-3.0**, su propia página | 🚫 De facto Linux, estancado desde 2022, y no localicé su repositorio |
| **POVME** | Mide volumen de cavidad sobre ensembles | **MIT**, `LICENSE` | 🚫 **Python 2**: el wheel es `py2-none-any` y el código tiene `print` de Python 2. Y mide volumen, no rankea |
| **CASTp / CASTpFold** | — | Sin confirmar | 🚫 Sólo servicio web, sin código ni licencia |

### Aguas estructurales frente a desplazables: el hueco que el roadmap pide y nadie cubría

`FEP-02` pide documentar «aguas estructurales frente a desplazables», y `REC-09` midió que `1fkh`
pasa de +2,550 a −10,369 quitando dos moléculas de agua. No había candidato para eso en la primera
tanda. Ahora sí:

| Proyecto | Por qué valdría la pena | Licencia (leída de) | Viabilidad |
|---|---|---|---|
| ⭐ **SSTMap** | GIST y HSA: el análogo abierto más cercano a SZMAP o WaterMap, y **lee trayectorias por MDTraj/ParmEd, o sea lo que tu OpenMM ya produce**. Responde exactamente la pregunta de `FEP-02` | **MIT**, `LICENSE` | CLI `run_hsa` y `run_gist` usables en subproceso, más API Python. ⚠️ `setup.py` pinea `parmed==3.2.0` y `matplotlib==2.2.3`, de 2018: hay que parchear los pines para 3.11 |
| **HydrationSitePrediction** | De los autores de WATsite: un modelo de localización y otro de termodinámica | **MIT**, `LICENSE` | PyPI 0.1.3, `>=3.11`. ⚠️ El wheel pesa 0,06 MB, así que **los pesos no van dentro** y no se localizó dónde se alojan: tamaño y licencia sin confirmar |
| **RISMiCal** | 3D-RISM con licencia permisiva. Importa porque **el `rism3d.snglpnt` de AmberTools es GPL** y éste no | **MIT**, `LICENSE` | Fortran, binario standalone, proceso separado por diseño. Sin instrucciones de Windows |
| **Packmol** | Empaquetado y solvatación | **MIT**, `LICENSE` | ⭐ **Hay wheel de PyPI con `win_amd64` y manylinux** (paquete `packmol` 100.4.0, 3 dic 2026): binario instalable por pip en tus dos plataformas. ⚠️ La API de GitHub devolvió `archived: true` para `m3g/packmol` y la página no muestra aviso de archivado: señales contradictorias, conviene comprobarlo |
| **PLUMED** | Muestreo avanzado | **LGPL-3.0**, `COPYING.LESSER` | v2.10.3 del 18 dic 2026. ⚠️ Windows es un build CMake/MSVC que su propio README llama «experimental, not the official build system», sin OpenMP ni plugins, y **PyPI no publica un solo wheel en todo su historial** |
| **openmm-plumed** | Acopla PLUMED a tu OpenMM | ⚠️ **Sin fichero de licencia** y campo `license` nulo; las cabeceras de código sí llevan el MIT de OpenMM | 🚫 Pídeles que añadan el `LICENSE` antes de redistribuir. Y conda-forge sólo da Linux y macOS |
| **cpptraj / pytraj** | Análisis de trayectorias | 🚫 **GPL-3.0-or-later** (`LICENSE` de cpptraj) | pytraj además está muerto: último release en PyPI de mayo de 2020, sin cp311 ni Windows. **Tu MDAnalysis 2.10.0 ya cubre esto** |

### Plegado: dos creencias extendidas que ya son falsas

Dos correcciones que importan porque mucha gente sigue descartando estos pesos por no comerciales:

- **Los parámetros de AlphaFold2 son CC BY 4.0, no CC BY-NC.** El README de `google-deepmind/alphafold`
  dice que «the AlphaFold parameters and CASP15 prediction data are made available under the terms of
  the CC BY 4.0 license», y OpenFold documenta que eso «replaces the original, more restrictive
  CC BY-NC 4.0 license as of January 2022». Son ~5,3 GB y **sí admiten uso comercial con atribución**.
- **ESM-3 ya es MIT.** El `LICENSE.md` de `evolutionaryscale/esm` dice hoy «License (MIT) / Copyright
  2026 Chan Zuckerberg Biohub, Inc.», y el README lo confirma. Pasó de la antigua licencia no
  comercial de EvolutionaryScale a MIT bajo CZ Biohub.

| Proyecto | Licencia del código / de los pesos | Viabilidad en tu hardware |
|---|---|---|
| **LocalColabFold** | **MIT** / pesos de AlphaFold2 **CC BY 4.0** | ⚠️ En Windows **sólo bajo WSL2**, según su propio README y su FAQ. Offline posible, pero las bases son enormes |
| **OpenFold** | **Apache-2.0** / pesos **CC BY 4.0** | Sin commits desde diciembre de 2025. Tamaños de pesos sin confirmar |
| **ESM-2 / ESMFold** | **MIT** / pesos **MIT** | Es lo que ya ofreces como descarga de 8,4 GB. ⚠️ El repo está **archivado**, congelado desde febrero de 2024 |
| **ESM-3 / ESMC** | **MIT** (CZ Biohub) / ESMFold2 **MIT** | ESMFold2 son 7B parámetros (~28 GB en fp32): imposible en 6 GB. **ESMC-300M y ESMC-600M sí cabrían**, si alguna vez quieres embeddings de secuencia |
| 🚫 **Chai-1** | **Apache-2.0 el código Y los pesos**, dicho explícitamente en su README: «can be used for both academic and commercial purposes, including for drug discovery» | 🚫 **La mejor licencia del lote y aun así imposible**: «requires Linux» y exige **bfloat16**, que tu GTX 1660 (Turing, SM 75) no tiene. Y 6 GB está muy por debajo del mínimo |
| ⭐ **LigandMPNN** | **MIT**, y su README dice en la primera línea «The code and model parameters are available under the MIT license» | **Puntúa mutaciones con el ligando en el contexto**, que es el escenario exacto de tu §6 del roadmap (EGFR, ALK, BCR-ABL). No es ΔΔG físico, pero es un filtro barato, sin GPU, antes de gastar FEP. PyTorch puro, corre en CPU |
| **ProteinMPNN** | **MIT**, con los pesos dentro del repo (~6,7 MB cada uno) | Offline total, CPU, sin descargas |

## 11. Cadena de suministro: tres hallazgos abiertos de la auditoría tienen herramienta estándar

La auditoría del 23 de diciembre dejó esto: `A4` (174 pines sin un solo hash), `A9` (la guarda de
secretos vive sólo en un hook local, con cinco patrones) y `A12` (cero análisis de vulnerabilidades
en Python y Rust). Y `A3`: el SBOM propio describe Windows. Las cuatro cosas tienen herramienta
madura, permisiva y offline.

El condicionante que manda es `A1`: **la CI no corre en la rama desde la que entregas**. Por eso las
tres que elijo son un binario o un comando que se invoca desde el script de release, sin depender de
arreglar GitHub Actions primero.

| Proyecto | Por qué valdría la pena, en concreto | Licencia (leída de) | Viaja |
|---|---|---|---|
| ⭐ **OSV-Scanner** | **Cierra dos huecos de una vez.** Lee `requirements.txt` y `Cargo.lock` directamente, así que cubre a la vez tus 174 pines de Python y tus 339 crates, que hoy tienen **cobertura cero**. Y **sustituye `scripts/generate_sbom.py`** con `--format cyclonedx-1` o `--format spdx-2-3`, o sea deja de ser un JSON propio que ningún auditor ni comprador sabe leer. Un solo binario estático de Go: no añade ni Python ni toolchain de Rust al build | **Apache-2.0**, `LICENSE` | Sólo CI. v2.8.1 del 22 dic 2026 |
| ⭐ **`--require-hashes`** | No añade herramienta: **son dos flags** sobre un paso que ya existe. Hoy cualquier wheel servido bajo el mismo nombre y versión se instala sin rechistar; con hashes, la sustitución falla en el acto. Nada de lo que tienes hoy detecta eso | `uv`: **MIT OR Apache-2.0**. `pip`: **MIT** | Build. ⚠️ Es **todo o nada**, y **las dependencias de build en el entorno aislado no se verifican** ni en pip ni (salvo el experimental `--require-build-hashes`) en uv |
| ⭐ **gitleaks** | Pasa de **5 patrones** a **222 reglas** en el config que distribuye. Y lo decisivo: tu hook mira sólo lo que se empuja, así que **lo ya commiteado es invisible hoy**; `gitleaks detect` recorre el histórico entero. Una clave filtrada hace seis meses no la ve nada de lo que tienes | **MIT**, `LICENSE` | Sólo CI, cero red, cero base de datos. ⚠️ Último release 21 feb 2026 |
| **cargo-deny** | La pondría cuarta, y por una razón que va más allá de la lista: `cargo deny check licenses` es **lo único que protege tu modelo de licenciamiento**. Una crate GPL o AGPL enlazada dentro del binario Rust es un problema serio con PolyForm más licencia comercial, y **hoy nada lo comprueba**. Un comando cubre `licenses`, `bans`, `advisories` y `sources` sobre las 339 crates | **MIT OR Apache-2.0**, `Cargo.toml` y los dos ficheros | Sólo CI. Offline con `--offline`; la advisory-db de RustSec son **3,3 MiB** |
| **cosign** | Es la respuesta a «no firmas nada», y encaja porque el bundle de Sigstore **ya transporta timestamps RFC 3161**, que es justo lo que construiste | **Apache-2.0**, `LICENSE` | ⚠️ No es barato: o gestionas claves propias (`generate-key-pair` más `sign-blob --key`, sin servicio alojado) o aceptas que el modo sin clave **publique tu identidad de forma permanente y pública** en Rekor. Es una decisión de producto |
| **Syft** | SBOM en CycloneDX y SPDX, sin base de datos ni red | **Apache-2.0**, `LICENSE` | Sólo CI. Se solapa con OSV-Scanner |
| **cyclonedx-bom** y **cargo-cyclonedx** | SBOM nativo por ecosistema. `cyclonedx-bom` tiene subcomando `requirements`, que es el formato que ya tienes | **Apache-2.0**. ⚠️ `cargo-cyclonedx` declara `Apache-2.0 AND MIT` en el crate y sólo Apache en el `LICENSE` de la raíz: discrepancia sin resolver | Sólo CI |
| **Las especificaciones** | Ninguna obliga a licenciar tu código de ninguna manera. **Emitir CycloneDX o SPDX es compatible con PolyForm más licencia comercial** | CycloneDX: **Apache-2.0**, y es un estándar de Ecma (ECMA-424) con política de patentes libre de regalías. SPDX: **Community Specification License 1.0** más CC-BY-3.0 | — |
| **pip-audit** | Alternativa a OSV-Scanner para Python | **Apache-2.0**, `LICENSE` | ⚠️ **No tiene modo offline**: no existe `--offline`; `--cache-dir` es sólo caché HTTP de PyPI. Por eso OSV-Scanner le gana en tu caso |
| **cargo-audit** | Vulnerabilidades de Rust | **Apache-2.0 OR MIT** | Offline con `--db` y `--no-fetch`; añade `--no-yanked` para offline puro |
| **Grype**, **Trivy** | Escáneres generalistas | **Apache-2.0** ambos | Offline soportado. ⚠️ Tamaños de sus BD **sin confirmar**. Y **Trivy envía telemetría** a `check.trivy.dev`: desactívala con `--disable-telemetry` |
| **in-toto** | Procedencia de build **sin ningún servicio alojado**: layout firmado por el dueño, metadatos por cada paso | **Apache-2.0**, `LICENSE` | Sólo CI. ⚠️ El más inactivo del bloque: sin commits desde agosto de 2026 |
| **SLSA** | Es una especificación, no una herramienta | **Community Specification License 1.0** | La especificación no exige servicio alojado; sus implementaciones de referencia corren en GitHub Actions |
| **reuse**, **scancode-toolkit**, **pip-licenses** | Cumplimiento de licencias | `reuse`: **GPL-3.0-or-later** el código. `scancode`: **Apache-2.0 AND CC-BY-4.0**. `pip-licenses`: **MIT** | Todas sólo CI, **así que la GPL de `reuse` no activa nada**. `pip-licenses` va más al día que `licensecheck` |
| 🚫 **trufflehog** | Verifica si un secreto está vivo | **AGPL-3.0**, `LICENSE` | Sólo CI, así que la AGPL no alcanza al producto. Pero **envía secretos candidatos a APIs de terceros**, que es un comportamiento discutible en un producto que se vende como offline. No lo pondría por delante de gitleaks |
| 🚫 **detect-secrets** | — | **Apache-2.0** | El más estancado: último release mayo de 2024 |

## 12. Pruebas y reproducibilidad: el hallazgo A2, y por qué la respuesta no es una dependencia

`A2` de la auditoría: los artefactos se entrenaron bajo xgboost 2.1.4, scikit-learn 1.6.1,
numpy<2.1 y torch 2.6.0, y se cargan bajo xgboost 3.2.0, scikit-learn 1.8.0, numpy 2.4.4 y torch
2.13.0, **sin una sola comprobación de versión en el código**.

Busqué herramienta para eso y la conclusión honesta es que **lo más barato son unas 20 a 40 líneas
tuyas y ninguna dependencia nueva**. Vale la pena explicar por qué, porque las dos respuestas
obvias del campo no sirven:

**El `InconsistentVersionWarning` de scikit-learn no te cubre.** Su código graba el sello sólo si
`type(self).__module__` empieza por `"sklearn."`. `XGBClassifier` hereda `__getstate__` de
`BaseEstimator`, pero su módulo es `xgboost.sklearn`, que **no** empieza por `sklearn.`. Resultado:
**para tus artefactos de xgboost no se graba sello ni se comprueba nada, en absoluto.** Tu salto de
2.1.4 a 3.2.0 es exactamente el caso ciego. Y aunque lo cubriera, sólo mira sklearn: nada de numpy,
scipy, torch ni BLAS, y es un warning, no un error.

**skops tampoco.** Revisé su código: el único `__version__` que escribe es `_skops_version`, el suyo
propio, más un entero de protocolo de su formato. **No graba ni comprueba sklearn, numpy, scipy,
xgboost ni torch.** Reconstruye vía `__setstate__`, así que emite el mismo warning de sklearn con el
mismo punto ciego. Su valor real es otro y es legítimo: **cargar deja de ser ejecución de código
arbitrario**, y `get_untrusted_types` permite auditar qué tipos trae el fichero. Para un producto
cuya tesis es la auditabilidad eso es un buen argumento, pero **es otro expediente, no éste**.

| Opción | Qué detecta | Qué no detecta | Trabajo |
|---|---|---|---|
| ⭐ **Grabar las versiones en el manifiesto y comprobarlas al cargar** | Exactamente lo que `A2` señala, para **todas** las librerías que decidas listar, xgboost y torch incluidos | Si las predicciones cambiaron de verdad. Mismo numpy con otro BLAS y los resultados se mueven sin que ningún string cambie | **~20 a 40 líneas.** Ya tienes dónde ponerlo: un campo más en el model-manifest que ya hasheas, sellas con RFC 3161 y verificas en CI. Coste marginal casi nulo. Y scikit-learn **ya depende de `threadpoolctl`**, así que puedes grabar el backend BLAS realmente cargado sin añadir nada al árbol |
| **skops** | Nada sobre versiones que no detecte ya el pickle | xgboost por completo | Medio día a dos días, y **añade una dependencia que viaja**. Adóptalo por seguridad de deserialización si quieres, no por esto |
| **ONNX** | Es el único que hace que la versión de entrenamiento **deje de importar estructuralmente**, en vez de avisarte. `ir_version` y los opsets van registrados y `onnxruntime` rechaza lo que no soporta | No graba qué sklearn o xgboost lo produjo, salvo que lo metas en `metadata_props`: **sigues necesitando la opción 1** para la procedencia. Y `onnxruntime` tiene su propia versión, que también mueve decimales | El mayor con diferencia: convertir, validar paridad artefacto a artefacto, reescribir la inferencia y **enviar onnxruntime**. Días si todo es sklearn y xgboost estándar; semanas si hay pasos propios |

**Y una cosa más, que es la que de verdad detecta el drift:** un golden de predicciones. N filas de
entrada fijas más las salidas esperadas con tolerancia, aseverado en CI. Eso coge el drift venga de
la versión, del BLAS o del compilador. Es la única dependencia nueva que recomiendo de esta área:
**`pytest-regressions`** (MIT), cuyo `ndarrays_regression` compara arrays con tolerancias y encaja
con el `backend/tests/goldens` que ya tienes. Detectar no es arreglar: con esto el drift se vuelve
visible, pero el salto de versiones sigue ahí hasta que congeles el entorno o reentrenes y vuelvas a
sellar.

| Proyecto | Por qué valdría la pena | Licencia (leída de) | Viaja |
|---|---|---|---|
| ⭐ **pytest-regressions** | `ndarrays_regression` con tolerancias numéricas, que es lo que un golden de salidas de modelo necesita | **MIT**, `LICENSE` | Sólo CI. 3.1.1, 23 dic 2026, `>=3.11` |
| ⭐ **Schemathesis** | Prueba tu contrato OpenAPI **por propiedades**, generando casos, en lugar de comprobar que el fichero valida. Y `schemathesis.openapi.from_asgi` prueba tu FastAPI **en proceso, sin levantar servidor** | **MIT**, `LICENSE` | Sólo CI. 4.36.5, 22 dic 2026, `>=3.11`, pide `pytest<10,>=8.4`: tu 9.1.1 encaja |
| **Hypothesis** | Pruebas por propiedades donde hoy hay casos fijos. Para un proyecto cuyo activo es decir cuándo no fiarse de un número, generar entradas adversarias es lo suyo | **MPL-2.0**, `LICENSE.txt` | Sólo CI, **así que el copyleft débil de MPL no activa nada**. Dependencia core única: `sortedcontainers` |
| **syrupy** | Snapshots de estructuras y JSON | **MIT** | Sólo CI. Complementa a pytest-regressions, que es mejor para arrays |
| **openapi-spec-validator** | Lo mínimo para una puerta de contrato OpenAPI, 6 dependencias | **Apache-2.0** | Sólo CI |
| **ONNX, skl2onnx, onnxmltools** | La ruta larga de la tabla de arriba. `onnxmltools` es el que convierte xgboost | **Apache-2.0** los tres | Conversión en CI; `onnxruntime` (**MIT**) viaja, y ya lo llevas |
| **treelite** | ⚠️ **Ya no es un compilador**: su README lo define hoy como «a universal model exchange and serialization format for decision tree forests». La generación de C se separó a `tl2cgen`, cuyo último release es de marzo de 2024. Lo que sí te sirve es justamente eso: **un formato de serialización de ensembles independiente de la librería que los entrenó** | **Apache-2.0** | Viajaría |
| ⭐ **RO-Crate** | Empaquetar cada experimento sellado con sus metadatos, en un formato que otros grupos saben leer. **Encaja con `FEP-05` y `FEP-06`**, que son export reproducible y el dry-run de transferencia, y `FEP-06` es «el más valioso del programa entero ahora mismo» según tu roadmap | **Apache-2.0**, `LICENSE` | Ligero, podría viajar. 0.17.0, 2 dic 2026 |
| **Snakemake** | Reproducibilidad del pipeline de entrenamiento. **Sospecha resuelta: es MIT**, leído el `LICENSE.md` entero, sin cláusula de citación añadida | **MIT**, `LICENSE.md` | Sólo CI |
| 🚫 **m2cgen** | — | MIT | Muerto: último commit octubre de 2022. No conoce el formato de xgboost 3.x |
| 🚫 **pytest-randomly** | Reordena tests y resiembra las semillas | MIT | 🚫 **Rompería la determinación de tus experimentos sellados** si los goldens dependen de la semilla. Para un proyecto cuyo valor es la auditabilidad, no es un detalle menor |
| 🚫 **MLflow**, **DVC** | Registro de experimentos | Apache-2.0 | Se solapan con el registro que ya tienes y pesan: MLflow arrastra Flask y gunicorn (usa `mlflow-skinny` si acaso), DVC trae 42 dependencias core. Ninguno necesita servidor: MLflow cae a SQLite local, DVC a `.dvc/cache` |
| 🚫 **reprozip** | Empaquetar un experimento entero | **BSD-3-Clause** | 🚫 **Sólo Linux**: su único wheel cp311 es manylinux y su propio clasificador dice `POSIX :: Linux`. Desempaqueta en Windows, empaqueta sólo en Linux |

## 13. El asistente local: 156 documentos que MolChat no puede leer

Tienes 156 markdown en `docs/` y un registro de 151 experimentos sellados, todo local, y tu asistente
**no puede buscar en nada de eso**. Es el hueco más visible para un usuario y el más barato de todos
los de este documento.

**Lo más pequeño que lo resuelve: `bm25s`, que añade 0,07 MB al instalador.** MIT, Python puro con
numpy como única dependencia obligatoria, igual en Windows y en Linux, sin modelo, sin red, sin
pesos que auditar.

La razón no es el tamaño, es que **encaja con tu corpus**. BM25 falla cuando el usuario pregunta con
palabras distintas a las del documento; tu documentación es vocabulario técnico exacto: Vina,
Ketcher, PDBQT, nombres de función, identificadores de experimento. **Un embedding pequeño de 384
dimensiones acerca ruido y no sabe distinguir `MF-33-A2` de `MF-33-A3`.** Para un registro de 151
experimentos sellados, la coincidencia léxica exacta no es una aproximación: es la respuesta
correcta. Y el cuello de botella no es la recuperación sino la generación, que en tu hardware tarda
segundos.

| Opción | Qué añade | MB al instalador |
|---|---|---|
| ⭐ **BM25 puro** | `bm25s` (**MIT**), más `PyStemmer` opcional | **0,07 MB**, o 0,3–0,6 MB con stemmer |
| ⭐ **GGUF sobre tu propio llama.cpp** | `bge-small-en-v1.5-Q8_0.gguf` de **ggml-org**, que es la organización de llama.cpp, licencia **mit** y con uso comercial explícitamente permitido por BAAI. Más `sqlite-vec` (**MIT OR Apache-2.0**) si quieres persistirlos junto a tu sqlalchemy. **Cero runtime nuevo**: `llama_cpp_python` ya hace embeddings con `Llama(model_path=..., embedding=True)` | **~37 MB**, o ~25 MB con el Q4_K_M de CompendiumLabs, también MIT |
| **model2vec + potion-base-8M** | Embeddings estáticos, todos los `potion-base-*` son **mit** (verificado uno a uno en su model card) | ~33 MB. ⚠️ Ahora depende de `model2vec-rs`, un binario nativo de ~3,1–3,7 MB por plataforma |
| **fastembed + ONNX** | `bge-small` ONNX | ~70–75 MB |
| 🚫 **Chroma** | | ~22 MB **y red en runtime**: su embedding por defecto descarga MiniLM de S3. En una app offline, ése es el modo de fallo que más dolería |
| 🚫 **sentence-transformers** | | 🚫 Exige `transformers>=5.0.0` y tú llevas **4.52.0**: conflicto directo. Y arrastra torch, scikit-learn y scipy para sacar un vector de 384 dimensiones |
| 🚫 **LanceDB** | | 🚫 ~181 MB entre las dos plataformas para indexar 156 markdown. El peor ratio de la lista |

**Y no necesitas base vectorial.** Unos 2.500 fragmentos por 384 dimensiones por 4 bytes son **~3,8 MB
de vectores**: un producto escalar con numpy tarda microsegundos en 4 núcleos. FAISS (16–19 MB),
`usearch` (0,3–2,2 MB) y LanceDB son innecesarios a esta escala; `usearch` (**Apache-2.0**) sería el
único defendible si algún día pasas a cientos de miles de fragmentos.

Lo eficaz de verdad es el **híbrido**: `bm25s` más los vectores de bge-small, fusionando los dos
rankings. Techo total **~37 MB sobre 2,9 GB, un 1,3 %**, todo MIT y todo offline.

Dos avisos verificados: **`sqlite-vec` carga una extensión de SQLite**, así que tu CPython embebido
tiene que estar compilado con `enable_load_extension` y hay que activarlo a mano; compruébalo antes
de comprometerte. Y **`sqlite-lembed`**, que sobre el papel sería perfecto porque genera embeddings
desde GGUF dentro de SQLite, **no tiene fichero de licencia** —404 en `LICENSE`, `LICENSE-MIT`,
`LICENSE-APACHE` y `Cargo.toml`— y su README se define como «a work-in-progress». No lo embebas.

Modelos de embedding **prohibidos** con tu licencia comercial: **`jinaai/jina-embeddings-v3` es
`cc-by-nc-4.0`** y está en el registro por defecto de fastembed, y **`google/embeddinggemma-300m`
lleva la licencia Gemma**, que no es OSI y trae política de uso prohibido.

## 14. Empaquetado: un riesgo que hoy no te toca, y un aviso pequeño

**WiX Toolset cobra por uso comercial.** No es sólo la MS-RL: su `OSMFEULA.txt` dice que la cuota
«applies only to Users that use the Software as part of revenue-generating activities» con «annual
gross revenue greater than or equal to US$10,000», y que quien factura menos está exento. Aplica
**sólo al Binary Release**, es decir al paquete NuGet precompilado: «User may independently compile
binaries from the Software's source code without this Agreement». Lo verifiqué leyendo el fichero.

**No te toca hoy:** `frontend/src-tauri/tauri.conf.json` declara `bundle.targets: ["nsis"]`, así que
tu instalador de Windows lo construye NSIS, no WiX. Pero si alguna vez pasas a MSI —y el MSIX de la
Store es otra cosa— esto entra en juego, y compilar WiX desde fuente exige Visual Studio 2026 con
media docena de targeting packs. Conviene saberlo antes, no después. Por cierto, sus versiones vivas
son la **7.0.1 del 26 de octubre de 2026** y la serie 6; v4 y v5 ya no son lo actual.

**Aviso pequeño, de leer tu árbol:** no encontré NSIS en
`frontend/public/legal/THIRD_PARTY_NOTICES.md`. El bundler NSIS de Tauri empaqueta su stub dentro del
instalador `.exe`, así que probablemente merezca una fila en esa tabla, igual que la tipografía
DarkGarden de ReportLab. Es exactamente el tipo de cosa que tu propia guarda
`check_copyleft_en_runtime.py` existe para cazar.

| Proyecto | Por qué valdría la pena | Licencia (leída de) | Veredicto |
|---|---|---|---|
| **nfpm** | Genera `.deb` y `.rpm` **sin dpkg ni rpmbuild instalados**, y su `.goreleaser.yml` compila para Windows con `CGO_ENABLED=0`: puedes construir paquetes Linux **desde Windows** | **MIT**, `LICENSE.md` | Sólo build. v2.49.0, 12 nov 2026 |
| 🚫 **tauri-plugin-updater** | — | **Apache-2.0 OR MIT** | 🚫 Exige un endpoint HTTPS y **firma obligatoria que «cannot be disabled»**. Para una app offline de la Store es peso muerto y una clave privada que custodiar: la Store actualiza, y en Linux lo hacen los repos del sistema |
| 🚫 **appimage-builder** | — | **MIT** | 🚫 Sin release desde julio de 2022, Linux only. Tauri 2 ya genera AppImage |
| 🚫 **linuxdeploy** | — | **MIT** | 🚫 Todas sus releases son `1-alpha-*`: nunca salió de alfa |

## 15. Los cinco de esta tanda

1. **fpocket, que ya es MIT** (§10). La razón por la que lo reimplementaste desapareció en 2020.
   Úsalo primero como verdad de referencia para medir de verdad esos 8 Å; eso no cuesta integrarlo.
2. **P2Rank en modo `rescore`** (§10). El mayor salto de ranking de todo el documento, y reutiliza
   los bolsillos que tu detector ya produce. Pide JVM y va en subproceso por los JARs GPL de Weka.
3. **OSV-Scanner** (§11). Cierra `A12` y `A3` de una vez: vulnerabilidades de Python y Rust, y un SBOM
   en CycloneDX o SPDX que alguien más sepa leer. Un binario, sin tocar la CI rota.
4. **Las 20 a 40 líneas que graban y comprueban las versiones de entrenamiento** (§12), más un golden
   de predicciones con `pytest-regressions`. Cierra `A2` sin añadir nada que viaje.
5. **`bm25s`** (§13). 0,07 MB y tu asistente empieza a poder responder sobre tus propios 156
   documentos. El mejor retorno por megabyte del documento entero.

Justo detrás: **`--require-hashes`** (dos flags, cierra `A4`), **gitleaks** (222 reglas contra cinco,
y recorre el histórico), **cargo-deny** por `check licenses`, que es lo único que protegería tu modelo
de licenciamiento en el lado Rust, y **SSTMap** para las aguas de `FEP-02`.

## 16. Lo que no pude confirmar en esta tanda

- Si `m3g/packmol` está **archivado**: la API dijo `archived: true` y la página no muestra aviso.
- Tamaños de las bases de datos de **Grype** y **Trivy**.
- Tamaños exactos de los pesos de **Chai-1**, **OpenFold** y **LigandMPNN**, y las etiquetas de
  licencia por modelo de **ESMC-300M** y **ESMC-600M**.
- La licencia de **`sqlite-lembed`**: 404 en los cuatro ficheros donde debería estar.
- La licencia y la ubicación del checkpoint de **HydrationSitePrediction**.
- El repositorio de **ghecom**: su web dice que hay uno en GitHub y no lo localicé.
- La declaración formal de fin de vida de **WiX v4 y v5**.
- La discrepancia de licencia de **cargo-cyclonedx** (`Apache-2.0 AND MIT` en el crate, sólo Apache
  en la raíz) y la de **prance** (`MITNFA` en PyPI, MIT puro en el fichero).
- El traspaso de **DVC** de `iterative/dvc` a `treeverse/dvc`: el `LICENSE` es idéntico, el motivo no
  se confirmó.
- **Fechas de último commit** de buena parte de los proyectos de §13 y §14: la API de GitHub estuvo
  cerrada en esas consultas y se usaron las fechas de publicación en PyPI, crates.io y npm, que sí
  son en vivo.

Nada de esta tanda se midió ni se instaló. Las recomendaciones son propuestas de experimento, no
resultados sellados, y entran por donde manda `50_ROADMAP.md` §9.
