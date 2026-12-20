# Auditoría técnica de la pestaña Batch (Cohortes) y plan de escalado (500 → 5,000 → 50,000 → 500,000)

| Campo | Registro |
|---|---|
| Fecha | 2026-12-02 |
| Código de referencia | `e9f85efe` (rama `codex/release-hygiene`) |
| Alcance | Auditoría estática + verificación HTTP local de la pestaña **Batch / Lotes** (`/evaluation/batch`) y su pipeline real en backend, persistencia y frontend |
| Modificaciones al código fuente | **Ninguna** (documento de diagnóstico y especificación ejecutable para el equipo de ingeniería) |
| Kit de simulación generado | `dist/colab_batch/simulacion_batch_500_moldesign.ipynb` + `dist/colab_batch/moldesign_batch500_colab_bundle.zip` |
| Documentos relacionados | `AGENTS.md`, `docs/auditorias/lotes-frente-a-evaluacion-2026-11-15.md`, `docs/57_COHORT_PREFLIGHT_V1.md`, `docs/64_GATE_RUNTIME_BATCH.md` |

---

## 1. Resumen ejecutivo

### 1.1 Qué es realmente hoy la pestaña «Batch»
La pantalla **Lotes / Batch** (`/evaluation/batch`, `frontend/app/evaluation/batch/page.tsx`) **no utiliza** el endpoint legado `POST /evaluation/batch` (`backend/api/routers/batch.py`). Desde la transición a Cohortes, la interfaz opera exclusivamente sobre el sistema durable de **Cohortes**:

1. `POST /evaluation/cohorts/preflight` — validación química, canonicalización, detección de duplicados y firma `cohort_fingerprint` (`backend/api/routers/evaluation_cohorts.py`).
2. `POST /evaluation/cohorts` — recálculo de preflight, verificación de `expected_fingerprint` y congelado inmutable en SQLite (`cohorts`).
3. `POST /evaluation/cohorts/{cohort_id}/runs?workers=W` — preparación única del receptor, congelado de `receptor_prepared_bytes` y creación de filas en `cohort_run_rows` (`backend/api/routers/evaluation_cohort_runs.py`).
4. `GET /evaluation/cohort-runs/{run_id}` — sondeo cada **2.5 s** desde el frontend mientras la corrida está activa (`queued`/`running`).
5. `GET /evaluation/cohort-runs/{run_id}/evidence?sort=afinidad_vina_observada` — cobertura con denominadores, embudo estructural (PoseBusters + PoseSelector), afinidad Vina observada y métricas etiquetadas (ROC-AUC, EF@1%/5%/10%, controles aparte).
6. `POST /evaluation/cohort-runs/{run_id}/dossier/preview` y `/dossier/package` — PDF ReportLab y paquete ZIP verificable (`manifest.json` + `checksums.sha256` + `rows.csv` + `evidence.json` + `inputs/`).

Cada fila elegible única ejecuta `services/pipeline/runner.py::run_pipeline` con `COHORT_RUN_STAGES = ("validation", "properties", "sa_filter", "conformer", "docking")`, excluyendo `xgb`, `clgnn`, `openmm`, `selectivity` y `ADMET-AI`. Sin embargo, el bloque post-etapas de `run_pipeline` ejecuta incondicionalmente varios cálculos costosos y no siempre necesarios para cohortes.

### 1.2 Conclusión principal
El cuello de botella para escalar de **500 → 5,000 → 50,000 → 500,000** tiene **dos naturalezas distintas** que deben resolverse en orden:

1. **Defectos de ingeniería del flujo actual (rompen a 5,000 y degradan ya a 500):**
   - Tormenta de $N$ conexiones/hilos SQLite simultáneos **antes** del semáforo al iniciar una corrida (`runs.py:318-328, 390`).
   - Sondeo cada 2.5 s que deserializa **todos los `EvaluationRunORM.snapshot_json` completos** (~80–150 KB/molécula) sólo para leer `task_id`, más un filtro **$O(N^2)$** (`evaluation_cohort_runs.py:149`, `evidence.py:133-159`) y un `IN (...)` que rompe `SQLITE_MAX_VARIABLE_NUMBER` (>32,766).
   - Llamada **síncrona en el event loop** a `compute_quantum_score` por cada molécula (`runner.py:914-926`), que ejecuta 2 embeddings ETKDGv3 + MMFF94 extra (y `xtb` si existe) para un índice que Cohortes descarta por completo.
   - Preflight síncrono en el event loop en `POST /preflight` y `POST /cohorts` (medido en local: 1.28 s + 3.22 s para 500 filas), más deserialización completa de `preflight_snapshot_json` al listar cohortes (`evaluation_cohorts.py:419`).
   - Múltiples subprocesos repetidos por molécula (`mk_prepare_ligand`, `mk_export`, `git status`/`git rev-parse`, PoseBusters en las 9 poses), reescritura con `os.fsync` del mismo receptor snapshot y recarga desde disco de `pose_selector_v06.xgb`.
2. **Límites físicos de cómputo y almacenamiento (mandan en 50,000 y 500,000):**
   - AutoDock Vina 1.2.7 es **100 % CPU** (Vina-GPU se retiró por divergencia FP32/FP64; `core/config.py:98`) y hoy está serializado a `VINA_PROCESS_LIMIT = 1`.
   - PoseBusters `dock` corre sobre **las 9 poses** de cada molécula (50 confórmeros por pose para `energy_ratio` = 450 embeddings/molécula, plazo 300 s).
   - Incluso eliminando todos los bugs de Python/SQLite y restringiendo PoseBusters al top-$K$, **500,000 moléculas × Vina `ex=8` en CPU** equivalen a ~**4,000+ core-horas** (~11 días en 16 núcleos dedicados; meses en Colab CPU), más decenas de GB en SQLite y millones de archivos si no se cambia el formato de persistencia.

### 1.3 Matriz de viabilidad actual por escala

Basada en tiempos reales medidos en el repositorio (`backend/services/estimacion.py`: 1 tanda de Vina = 25–36 s en 1WBM 30³ Å, más overhead de pipeline; ~10–18 s/mol promedio en 8–12 vCPUs y ~25–55 s/mol en 2 vCPUs para ligandos drug-like típicos con `ex=8`, `num_poses=9`):

| Escala ($N$) | Estado en código actual | Tiempo estimado (8–12 vCPUs) | Tiempo estimado (Colab 2 vCPUs) | SQLite + disco estimado (diseño actual) | Muros que rompen primero |
|---:|---|---:|---:|---:|---|
| **500** | **Operativo con fricciones** | ~1.2–2.5 h | ~3.5–7 h | ~60–100 MB DB + ~2,500 archivos | 500 conexiones SQLite en t=0; sondeo cada 2.5 s carga ~40–75 MB de `snapshot_json`; `compute_quantum_score` bloquea el loop; en Colab 2 vCPUs roza timeout de sesión. |
| **5,000** | **No funciona (crashea)** | ~12–25 h | ~1.5–3 días | ~0.6–1.0 GB DB + ~25,000 archivos | 1) `MAX_COHORT_ROWS=500`. 2) `runs.py:319` abre 5,000 hilos/FDs SQLite simultáneos en t=0 → crash OS/FD. 3) Sondeo cada 2.5 s carga ~500 MB + 25M ops $O(N^2)$ → OOM/freeze. 4) Preflight congela el servidor ~15–30 s. |
| **50,000** | **Imposible sin rediseño** | ~5–10 días | ~15–30 días | ~6–10 GB DB + ~250,000 archivos | Todo lo anterior + `sqlite3.OperationalError: too many SQL variables` (`IN` > 32,766 en `evidence.py:135`) + 2.5B ops/sondeo + `MAX_COHORT_FILE_BYTES=8 MB` + DOM frontend congelado (50k `<tr>`). |
| **500,000** | **Inviable en arquitectura y CPU actuales** | ~2–3 meses | ~5–10 meses | ~60–100 GB DB + ~2.5M archivos | Muro físico de CPU (Vina + PoseBusters en todas las filas), muro de inodos/filesystem, JSON blobs >200 MB y ZIP en RAM (`io.BytesIO`). Exige embudo multi-etapa y/o cómputo GPU/distribuido. |

---

## 2. Catálogo detallado de hallazgos de la auditoría

Cada hallazgo indica archivo, línea exacta, mecanismo, impacto por escala y restricciones del contrato científico.

### P0 — Críticos (rompen funcionalidad o escalado inmediato a 5,000+)

#### `BATCH-AUD-01` — Tormenta de $N$ conexiones/hilos SQLite antes del semáforo al arrancar la corrida
- **Ubicación:** `backend/services/cohort/runs.py:318-339` y `runs.py:390`.
- **Qué ocurre hoy:**
  ```python
  async def _una(fila: CohortRunRowORM) -> None:
      if await _cancel_requested(run_id):      # ← L319: FUERA del semáforo
          ...
      async with semaforo:                     # ← L328
          if await _cancel_requested(run_id):  # ← L331: comprobación repetida
  ...
  await asyncio.gather(*(_una(fila) for fila in ejecutoras), return_exceptions=True)
  ```
  `core/database.py:257` usa `NullPool` con `sqlite+aiosqlite`, donde **cada conexión abre un descriptor de archivo y un hilo dedicado de `aiosqlite`**. Al lanzar `asyncio.gather` con $N$ corrutinas simultáneas, todas entran inmediatamente en la línea 319 y abren $N$ conexiones concurrentes antes de tocar el semáforo.
- **Impacto:**
  - $N = 500$: pico de 500 hilos y 500 FDs en t=0 (latencia de arranque, riesgo de `database is locked` o `EMFILE` con `ulimit -n = 1024`).
  - $N = 5,000$: crash seguro por límite de hilos / descriptores del SO (`RuntimeError: can't start new thread` / `Too many open files`).
  - $N \ge 50,000$: además retiene $N$ objetos corrutina/Task en memoria simultáneamente.
- **Corrección requerida:** Reemplazar `asyncio.gather` de $N$ tareas por un **pool fijo de `workers` consumidores** sobre una `asyncio.Queue` (o índice compartido), comprobando cancelación únicamente justo antes de tomar el siguiente trabajo (y manteniendo un caché en memoria de cancelación actualizado por `cancel_run` + consulta periódica a DB).

#### `BATCH-AUD-02` — Sondeo cada 2.5 s carga todos los `EvaluationRunORM.snapshot_json` completos y ejecuta un cruce $O(N^2)$
- **Ubicación:** `backend/api/routers/evaluation_cohort_runs.py:148-203` (`_leer`) y `backend/services/cohort/evidence.py:107-160` (`collect_rows`).
- **Qué ocurre hoy:**
  - El frontend sondea `GET /evaluation/cohort-runs/{run_id}` cada **2.5 s** (`frontend/app/evaluation/batch/page.tsx:461`).
  - `_leer()` llama a `cohort_evidence.collect_rows(db, corrida.id)` **únicamente** para leer `task_id` y verificar `molecule_id` (líneas 190–194).
  - `collect_rows()` ejecuta `SELECT * FROM evaluation_runs ... WHERE id IN (...)` cargando el JSON completo (`snapshot_json`, que incluye las 9 poses PDBQT, todos los checks de PoseBusters, propiedades, avisos y trazas: ~80–150 KB por fila), instancia un `SimpleNamespace` por cada fila y luego filtra con:
    ```python
    return filas, {
        rid: result for rid, result in encontrados.items()
        if any(f.result_id == rid and f.molecule_id == result.molecule_id for f in filas)
    }
    ```
    Ese `any(... for f in filas)` dentro de la comprensión sobre `encontrados` es **$O(N^2)$**.
- **Impacto:**
  - $N = 500$: ~40–75 MB leídos y parseados de SQLite **cada 2.5 s** (en una corrida de 2 horas: >2,800 sondeos → >100 GB de lectura/deserialización) + 250,000 iteraciones/sondeo.
  - $N = 5,000$: ~500 MB/sondeo + 25,000,000 iteraciones/sondeo (~1–3 s bloqueando el event loop en cada sondeo → cola de peticiones colapsada y OOM).
  - $N \ge 50,000$: completamente inusable (GB por petición y minutos de CPU en un solo GET).
- **Corrección requerida:**
  1. Persistir `task_id` (y opcionalmente `observed_affinity_kcal`, `physical_status`, `pose_selection_status`) directamente en `cohort_run_rows` al cerrar cada fila (migración aditiva v31, nullable para compatibilidad con corridas anteriores).
  2. Hacer que `_leer()` **nunca** llame a `collect_rows()` para corridas nuevas (o, como respaldo para filas antiguas sin `task_id`, hacer un `SELECT id, task_id, molecule_id` sin `snapshot_json`).
  3. En `collect_rows()`, reemplazar el filtro $O(N^2)$ por un conjunto `esperados = {(f.result_id, f.molecule_id) for f in filas if f.result_id}` ($O(N)$).

#### `BATCH-AUD-03` — Límite `SQLITE_MAX_VARIABLE_NUMBER` en `IN (...)` dentro de `collect_rows`
- **Ubicación:** `backend/services/cohort/evidence.py:134-136` y `evidence.py:148-150`.
- **Qué ocurre hoy:** `EvaluationRunORM.id.in_(ids)` y `EvaluationResultORM.id.in_(faltantes)` pasan todos los UUIDs de golpe en una sola cláusula SQL `IN (?, ?, ...)`.
- **Impacto:** SQLite fija por defecto `SQLITE_MAX_VARIABLE_NUMBER = 32766` (y `999` en compilaciones antiguas). Cualquier corrida con >32,766 resultados distintos lanza **`sqlite3.OperationalError: too many SQL variables`**, rompiendo tanto `GET /cohort-runs/{id}` como `GET /evidence`, PDF y ZIP.
- **Corrección requerida:** Trocear las consultas `IN (...)` en bloques de ≤500 elementos (o unir mediante `JOIN cohort_run_rows` filtrando por `CohortRunRowORM.run_id == run_id`, evitando completamente el `IN`).

#### `BATCH-AUD-04` — `compute_quantum_score` corre de forma síncrona en el event loop en cada molécula de la cohorte y su resultado se descarta
- **Ubicación:** `backend/services/pipeline/runner.py:914-947` y `scripts/compute_quantum_features.py:114-140, 220-232, 386-417`.
- **Qué ocurre hoy:**
  - En el cierre de `run_pipeline` (fuera del bucle `for stage_id in ordered_ids`, por lo que corre **siempre**, también en Cohortes):
    1. Llama a `compute_quantum_score(pipeline_params.molecule_smiles)` **síncronamente dentro de `async def run_pipeline`** (sin `asyncio.to_thread`), congelando el event loop de FastAPI.
    2. `compute_xtb_features` ejecuta `AllChem.EmbedMolecule(ETKDGv3)` + `AllChem.MMFFOptimizeMolecule` **antes** de verificar `if not xtb_bin or not xtb_home: return {}` (línea 138).
    3. A continuación `compute_mmff_features` ejecuta un **tercer** `AllChem.EmbedMolecule(ETKDGv3)` + `MMFFGetMoleculeForceField`.
    4. Si `xtb` no está instalado, devuelve `None` y **no cachea `None`** en `quantum_cache.db` (línea 403), repitiendo ambos embeddings en cada corrida. Si `xtb` **sí** está instalado (como en desarrollo/desktop con `tools/xtb/`), corre `subprocess.run(xtb --sp --gfn 2)` **bloqueando el event loop entero** durante segundos por molécula.
    5. Cohortes nunca lee `quantum_score` ni `ums_score`. Además, el aviso de la línea 933 se añade a `context["scientific_warnings"]` **después** de que la línea 905 ya lo volcó a `docking.scientific_warnings` (aviso huérfano que se pierde).
- **Impacto:** Desperdicio directo de CPU + bloqueo del event loop (latencia de `/health` y sondeos) en las 500–500,000 moléculas.
- **Corrección requerida:**
  1. No ejecutar `compute_quantum_score` / `compute_universal_metal_score` ni `calculate_score_breakdown` / `ejecutar_m5` cuando el caller declara un conjunto restringido de etapas sin scoring compuesto (como Cohortes), o bien exponer un parámetro explícito `compute_auxiliary_scores: bool = True` que Cohortes pase en `False`.
  2. En `scripts/compute_quantum_features.py` (para Evaluación individual): comprobar `_find_xtb()` y `_get_xtb_home()` **antes** de generar confórmeros, reutilizar un solo confórmero, y ejecutarlo en `asyncio.to_thread` desde `runner.py`.

---

### P1 — Altos (cuellos de botella dominantes en 500 → 5,000 y bloqueantes en 50,000)

#### `BATCH-AUD-05` — Serialización total de Vina (`VINA_PROCESS_LIMIT = 1`) + 4 a 6 subprocesos por molécula
- **Ubicación:**
  - `backend/services/docking/search_policy.py:17` (`VINA_PROCESS_LIMIT = 1`) y `vina_service.py:97-128` (`vina_process_slot` + `FileLock`).
  - `backend/services/docking/vina_service.py:566-579` (`sys.executable -m meeko.cli.mk_prepare_ligand`).
  - `backend/services/docking/vina_service.py:1234-1245` (`sys.executable -m meeko.cli.mk_export`).
  - `backend/services/docking/vina_service.py:1454` y `130-154` (`_source_commit()` lanza `git status --porcelain` y `git rev-parse HEAD` **sin caché** por molécula).
  - `backend/services/chemistry/structural_evidence.py:734-742` (subproceso Python por molécula para PoseBusters).
- **Qué ocurre hoy:**
  - Aunque la UI deja elegir `workers = 1..4`, Vina sólo ejecuta **1 proceso a la vez** con `--cpu 0` (todos los núcleos). Según las mediciones de `estimacion.py:34`, con `exhaustiveness=8` darle más de 8 núcleos a una sola instancia de Vina **no acelera nada**: en un equipo de 16 núcleos, la mitad de la CPU queda ociosa durante Vina.
  - Además, cada invocación CLI de `vina --receptor ...` **recalcula los mapas de rejilla del receptor desde cero** (500 veces para el mismo receptor idéntico).
  - Cada molécula arranca 3 intérpretes Python nuevos (`mk_prepare_ligand`, `mk_export`, `structural_evidence`), pagando 3× el coste de importación de RDKit/Meeko/PoseBusters/pandas/scipy (~2–4 s de puro arranque por molécula), más 2 subprocesos `git` en entornos de desarrollo.
- **Impacto:** En 500 moléculas son **1,500–2,500 arranques de subprocesos**; en 5,000 son **15,000–25,000**.
- **Corrección requerida:** Ver Fase 1.6 y Fase 2.1–2.2 del plan (cachear `_source_commit()`, Meeko en memoria con pruebas de paridad, precomputación de mapas / paralelismo controlado `K` Vinas × `cpu_por_vina`).

#### `BATCH-AUD-06` — PoseBusters sobre todas las poses (`num_poses=9`) en subproceso por molécula
- **Ubicación:** `backend/services/pipeline/runner.py:1099-1106`, `backend/services/chemistry/structural_evidence.py:488-491, 697-766`, `pose_physical_validity.py:88`.
- **Qué ocurre hoy:** Por cada molécula de la cohorte, se lanza un proceso hijo Python (con plazo de 300 s) que corre PoseBusters `dock` sobre **todas** las poses (9 por defecto). Cada pose ejecuta `internal_energy` con `PB_DOCK_N_CONFORMEROS = 50` confórmeros ETKDG+MMFF → **450 confórmeros por molécula**. En anillos tensos (como el biciclo[1.1.1]pentano `4-67` de `8T69`) llega a agotar el timeout de 300 s.
- **Impacto:** Representa entre el **30 % y el 60 % del tiempo total** por molécula en Cohortes. A 50,000–500,000 moléculas es completamente inviable correrlo sobre todo el universo.
- **Corrección requerida:**
  - Corto plazo (500–5,000): reutilizar un **worker persistente de PoseBusters** (con reinicio tras timeout/muerte y límite de tareas por reciclado para evitar fugas de memoria) en lugar de pagar el cold-start de Python+PoseBusters en cada molécula, y evaluar si validar sólo pose 1 + pose recomendada o las 9 (decisión científica del propietario).
  - Mediano plazo (50,000–500,000): política explícita de embudo (validar sólo el top-$K$ por afinidad Vina observada; el resto queda con `stage_status = "not_evaluated"` y razón estable `NO_SELECCIONADA_EN_EMBUDO_FISICO`).

#### `BATCH-AUD-07` — Escrituras redundantes con `os.fsync` y recargas desde disco por cada molécula
- **Ubicación:**
  - `backend/services/docking/vina_service.py:1000-1003`: `await write_bytes(receptor_content, receptor_snapshot_path)` sobrescribe con archivo temporal + `os.fsync()` + `os.replace()` **el mismo archivo content-addressed** (`receptor_sha256`) en cada una de las $N$ moléculas.
  - `backend/services/chemistry/pose_selection.py:272-297`: lee `pose_selector_v06.xgb` y su JSON desde disco, calcula sus SHA-256 y carga un nuevo `XGBRanker` (`PoseSelector(...)`) **desde cero en cada molécula**.
  - `backend/services/cohort/runs.py:393-425`: actualiza las filas `reutilizadoras` (duplicados) en un bucle abriendo una transacción SQLite por fila en vez de una transacción por lote.
  - `backend/services/cohort/runs.py:124-144`: inserta las $N$ filas de `CohortRunRowORM` una por una vía `db.add()` en lugar de inserción por lotes.
- **Impacto:** En 5,000+ moléculas, cientos de `fsync` redundantes sobre el mismo archivo (en Windows/NTFS además aumenta riesgo de `PermissionError` concurrente cuando varios workers tocan el mismo `receptor_snapshot_path`), y recarga innecesaria de XGBoost miles de veces.
- **Corrección requerida:**
  - En `vina_service.py:1003`: comprobar si `receptor_snapshot_path` ya existe y tiene el tamaño/hash esperado antes de reescribir (y usar nombre temporal único, ya cubierto por `NamedTemporaryFile`).
  - En `pose_selection.py`: cachear instancia `PoseSelector` + hashes `(model_sha256, meta_sha256)` por `(modelo_path, meta_path, mtime_ns, size)` (verificando si el booster es thread-safe para inferencia o protegiendo `predict` con lock ligero).
  - En `runs.py`: insertar `cohort_run_rows` y cerrar `reutilizadoras` en transacciones por bloques de 500–1,000 filas.

#### `BATCH-AUD-08` — `POST /preflight` y `POST /cohorts` bloquean el event loop; `GET /cohorts` deserializa todo el snapshot
- **Ubicación:**
  - `backend/api/routers/evaluation_cohorts.py:249` y `314`: llaman a `build_cohort_preflight(...)` (CPU pura RDKit) **síncronamente dentro de `async def`**.
  - `backend/api/routers/evaluation_cohorts.py:419` y `services/cohort/repository.py:194`: `list_cohorts` selecciona `CohortORM.preflight_snapshot_json` completo (con todas las filas) y llama `_snapshot(fila).summary` (validación Pydantic completa de las $N$ filas) sólo para pintar el resumen en la barra lateral.
  - `backend/services/cohort/runs.py:106-108`: inserta `"row_seeds": {str(f.source_row_index): config.seed for f in planned}` dentro de `CohortRunORM.effective_config_json` ($N$ copias del mismo entero `42`, devuelto íntegro en cada sondeo cada 2.5 s).
- **Impacto:**
  - Medido en esta máquina (`e9f85efe`, 500 moléculas): `POST /preflight` bloquea el event loop **1.28 s** y `POST /cohorts` **3.22 s**. A 5,000 moléculas bloquea ~15–30 s; a 50,000 congela todo el backend durante minutos.
  - Con 10 cohortes de 5,000 filas guardadas, abrir la pestaña (`GET /evaluation/cohorts`) deserializaría y validaría 50,000 objetos `CohortRow` con Pydantic sólo para mostrar 10 tarjetas laterales.
- **Corrección requerida:**
  1. Ejecutar `read_cohort_file` + `build_cohort_preflight` mediante `await asyncio.to_thread(...)`.
  2. Añadir columna aditiva `summary_json` en `cohorts` (v31) y leer sólo `summary_json` en `list_cohorts` (con fallback a `_snapshot(fila).summary` en registros históricos).
  3. Dejar de escribir `row_seeds` redundante cuando todas las filas comparten `config.seed` (manteniendo lectura retrocompatible de `row_seeds` en `evidence.py:329` para corridas antiguas).

#### `BATCH-AUD-09` — APIs y UI sin paginación ni virtualización + `README.md` y ZIP enteros en RAM
- **Ubicación:**
  - `backend/api/routers/evaluation_cohort_runs.py:179-203` (`GET /cohort-runs/{id}` devuelve todas las filas `rows: list[...]`).
  - `backend/services/cohort/evidence.py:638` (`GET /evidence` devuelve `molecules` completo sin paginación).
  - `frontend/app/evaluation/batch/page.tsx:1120` (renderiza `filasVisibles.map(...)` como `<tr>` planos en el DOM sin paginación ni virtualización).
  - `backend/services/cohort/dossier.py:529-534` (`_readme_cohorte` escribe una línea por cada fila en `README.md` duplicando `rows.csv`).
  - `backend/services/cohort/dossier.py:597-705` y `services/dossier/package.py` (ensamblan todo el ZIP en `io.BytesIO()` en memoria; `evaluation_cohort_runs.py:671` devuelve `Response(content=datos)`).
  - `backend/services/cohort/schemas.py:69, 72` (`MAX_COHORT_ROWS = 500`, `MAX_COHORT_FILE_BYTES = 8 MB`).
- **Impacto:**
  - A 5,000 filas, el navegador y `GET /evidence` ya sufren lentitud visible (MB de JSON + 5,000 nodos complejos `<tr>` con `<BatchRowResult>`).
  - A 50,000–500,000 filas: OOM en navegador y en backend al generar el ZIP; `README.md` de decenas de MB; y un CSV de 500k SMILES ocupa 30–50 MB (>8 MB).
- **Corrección requerida:** Paginación explícita en `GET /cohort-runs/{id}/rows` y `GET /evidence` (o parámetros opcionales `offset`/`limit` retrocompatibles), virtualización/paginación en la tabla del frontend, truncado declarado de semillas en `README.md` (igual que `MAX_PDF_ROWS = 60` en el PDF, remitiendo a `rows.csv`), y escritura streaming del ZIP a disco temporal (`FileResponse` / `StreamingResponse`).

---

### P2 — Medios (eficiencia algorítmica y acumulación en memoria/disco)

#### `BATCH-AUD-10` — Búsqueda lineal $O(N \times D)$ de duplicados en `build_molecule_evidence`
- **Ubicación:** `backend/services/cohort/evidence.py:315-323`.
- **Qué ocurre hoy:** `hermana = next((otra for otra in filas if otra.source_row_index == fila.reused_from_row), None)` recorre toda la lista `filas` para cada fila duplicada sin afinidad.
- **Corrección:** Preconstruir `por_indice = {f.source_row_index: f for f in filas}` ($O(N)$) antes del bucle.

#### `BATCH-AUD-11` — Caché en memoria `LocalRuntimeStore` con LRU $O(K)$ y barrido completo en cada acceso
- **Ubicación:** `backend/utils/cache.py:75-126`.
- **Qué ocurre hoy:** `_memory_order` es una `list[str]`. Cada `get`, `set`, `push_stage_event` (~15 llamadas por molécula) ejecuta `_clean_expired()` iterando sobre todo `_memory_ttl` (hasta 10,000 claves) y `_touch()` llamando a `list.remove(key)` ($O(K)$).
- **Corrección:** Reemplazar `_memory` + `_memory_order` por `collections.OrderedDict` (`move_to_end` y `popitem(last=False)` son $O(1)$) y barrer expirados de forma amortizada (p. ej. cada 30 s o cada 256 escrituras).

#### `BATCH-AUD-12` — Explosión de archivos y tamaño SQLite a partir de 50,000 moléculas
- **Ubicación:** `backend/utils/local_storage.py:13-18`, `backend/services/docking/vina_service.py:1406-1416`, `backend/core/models.py:615-646`.
- **Qué ocurre hoy:** Por cada molécula única se escriben **5 archivos + 2 directorios** (`conformer.sdf`, `vina_input.pdbqt`, `provenance.json`, `poses.sdf`, `vina.log`) y **3 registros SQLite** (`molecules`, `evaluation_results`, `evaluation_runs` con `snapshot_json` completo).
- **Impacto:** A 500,000 moléculas son **~2.5 millones de archivos** (degrada severamente NTFS y cualquier backup/antivirus en Windows) y **50–100 GB** en `moldesign_local.db`.
- **Corrección requerida:** Sólo afecta a Fase 3 (50k–500k): introducir un modo de persistencia compacto para cribado masivo (ver §5, Fase 3).

---

### P3 — Higiene documental y brechas menores ya conocidas

#### `BATCH-AUD-13` — Docstring desactualizado sobre `xgb` en `execution.py`
- **Ubicación:** `backend/services/cohort/execution.py:33-38`.
- **Qué ocurre hoy:** El docstring aún declara como limitación que `xgb` se inyecta automáticamente por `required=True`. En realidad, la línea 69 y la línea 579 (`required_stage_ids=set(COHORT_RUN_STAGES)`) ya lo corrigieron y `xgb` no corre en cohortes. Conviene alinear el docstring para no confundir a futuros desarrolladores.

#### `BATCH-AUD-14` — Aviso perdido de índice cuántico en `runner.py`
- **Ubicación:** `backend/services/pipeline/runner.py:905` vs `933`.
- **Qué ocurre hoy:** `context["scientific_warnings"].append(...)` se ejecuta después de haber volcado `context["scientific_warnings"]` en `docking.scientific_warnings`. Se resuelve al limpiar `BATCH-AUD-04`.

#### `BATCH-AUD-15` — Brechas ya registradas en `docs/auditorias/lotes-frente-a-evaluacion-2026-11-15.md`
- Siguen abiertas como decisiones de producto independientes del escalado: (1) etiqueta del catálogo (`Verificado` / `Demostración`) dentro de `services/cohort/dossier.py`, (2) especie acoplada / `motivos_de_revision` por fila en el dossier de cohorte, y (3) estado de Preparación del receptor congelado en el dossier de cohorte. No mezclarlas con los PRs de rendimiento, pero tenerlas presentes al tocar `cohort_run_rows` y `dossier.py`.

---

## 3. Invariantes científicas y de contrato que NO se pueden romper

El equipo ejecutor debe tratar estas reglas como **criterios de rechazo automático de PR** (en línea con `AGENTS.md`):

1. **Inmutabilidad de la cohorte congelada:** `CohortORM` no se modifica tras crearse (`UPDATE` prohibido). Una corrida ejecuta únicamente el snapshot congelado, nunca re-lee `source_bytes` para recanonicalizar.
2. **Estabilidad de `cohort_fingerprint` y `run_fingerprint`:** `workers` y optimizaciones operacionales (Meeko in-process, caché de `PoseSelector`, paginación, chunking SQL) **no deben cambiar el fingerprint** ni el contrato de entrada de las cohortes existentes.
3. **Denominadores explícitos y sin pérdida silenciosa:** Ninguna fila del archivo original desaparece del recuento (`eligible_rows + not_eligible_rows == source_rows`). `failed` y `not_evaluated` nunca se fusionan ni se interpretan como evidencia negativa.
4. **Orden exclusivamente por afinidad Vina observada:** No reintroducir `total_score`, `early_exit` silencioso ni mezcla de receptores (`ALL`).
5. **Integridad de PoseBusters y PoseSelector:** Si una fase de embudo (50k–500k) no evalúa físicamente una molécula, debe declararla explícitamente `not_evaluated` con razón estable, jamás `passed` ni `failed`. El selector recomienda; nunca sobrescribe Vina top-1 ni altera afinidades.
6. **Aislamiento de propietarios:** Una cohorte o corrida ajena sigue respondiendo `404` (nunca `403`), verificando pertenencia al usuario en todas las consultas nuevas o paginadas.
7. **Semilla declarada y verificada:** La semilla efectiva y la observada en Vina siguen registrándose; las corridas históricas con `seed == 0` siguen bloqueándose como no reconstruibles.
8. **Sin red en ejecución:** Ninguna optimización puede introducir descargas silenciosas ni romper `frontend/scripts/check-no-remote-assets.js`.
9. **Honestidad de motor (`ENG-001` / `ENG-003`):** Si en Fase 3 se añade un motor GPU o un modo rápido `ex=1/2`, debe llevar su propio identificador de motor/protocolo en la procedencia y nunca etiquetarse como AutoDock Vina 1.2.7 FP64 `ex=8`.

---

## 4. Plan de mejora por fases (hoja de ruta para el equipo ejecutor)

### Fase 0 — Baseline medido antes de cambiar una línea (0.5 días)
**Objetivo:** Tener números exactos antes/después sobre la máquina de referencia (y opcionalmente un piloto rápido en Colab) para validar cada optimización con evidencia.

- Ejecutar el piloto de 20 moléculas (y opcionalmente 100–500 en escritorio) usando `dist/colab_batch/moldesign_batch500_colab_bundle.zip` o un script local que registre:
  - Tiempo medio y p95 por sub-etapa: `properties`, `conformer`, `mk_prepare_ligand`, `vina`, `mk_export`, `compute_quantum_score`, `PoseBusters (9 poses)`, `PoseSelector`, escrituras SQLite.
  - Latencia de `POST /preflight`, `POST /cohorts`, `GET /cohort-runs/{id}` (al 10 %, 50 % y 100 % de avance) y `GET /evidence`.
  - Pico de RSS, FDs abiertos, número de hilos en t=0 y tamaño final de `moldesign_local.db`.
- **Entregable:** JSON de baseline guardado junto al PR de Fase 1.

---

### Fase 1 — Estabilización y eliminación de bugs estructurales (prioridad inmediata · ~3–5 días)
**Meta:** Dejar el límite actual de **500 moléculas** sólido, fluido y sin bloqueos, y eliminar todos los muros de código que impiden pasar a **5,000 moléculas**. **Cero cambios en resultados científicos.**

| Tarea | Archivos objetivo | Cambio técnico concreto | Criterio de aceptación |
|---|---|---|---|
| **1.1 Pool fijo de consumidores en `execute_run`** | `backend/services/cohort/runs.py` | Reemplazar `asyncio.gather(*(_una(f) for f in ejecutoras))` por `workers` tareas consumidoras leyendo de una `asyncio.Queue` (o iterador). Comprobar `_cancel_requested` **dentro** del consumidor (nunca $N$ veces en t=0). Agrupar el cierre de `reutilizadoras` en lotes de ≤500 por transacción. Usar inserción por lotes en `create_run`. | Con 5,000 filas simuladas: hilos/FDs abiertos ≤ `workers + margen constante (<20)`, cero errores `database is locked` ni `EMFILE`. |
| **1.2 Desacoplar sondeo de `snapshot_json` + migración v31** | `backend/core/models.py`, `backend/core/database.py`, `backend/services/cohort/runs.py`, `backend/api/routers/evaluation_cohort_runs.py` | Subir `SCHEMA_VERSION` a `31` (aditiva, nullable): añadir `task_id` (y opcionalmente `observed_affinity_kcal`) a `cohort_run_rows`, y `summary_json` a `cohorts`. Al completar cada fila en `runs.py`, persistir `task_id`. En `_leer()` (`GET /cohort-runs/{id}`), leer directamente de `cohort_run_rows` sin llamar a `collect_rows()` (fallback selectivo de 3 columnas `id, task_id, molecule_id` sólo si hay filas históricas con `result_id != None` y `task_id == None`). | `GET /cohort-runs/{id}` sobre 5,000 filas completas responde en **< 150 ms** (sin tocar `snapshot_json`) y uso de RAM constante. |
| **1.3 Corregir `collect_rows` y `build_molecule_evidence` ($O(N)$ + chunking `IN`)** | `backend/services/cohort/evidence.py` | Trocear `IN (...)` en bloques de ≤500 (o reemplazar por `JOIN cohort_run_rows` con filtro `run_id` y `owner`). Sustituir `any(f.result_id == rid ... for f in filas)` por `valid_pairs = {(f.result_id, f.molecule_id) for f in filas if f.result_id}` ($O(N)$). Sustituir `next(otra for otra in filas ...)` por `by_row_index = {f.source_row_index: f for f in filas}` ($O(N)$). | Test unitario con **40,000 filas** en SQLite pasa sin `too many SQL variables` y `build_molecule_evidence` corre en < 1 s. |
| **1.4 Retirar `compute_quantum_score` síncrono de Cohortes** | `backend/services/pipeline/runner.py`, `backend/services/cohort/execution.py`, `scripts/compute_quantum_features.py` | Añadir flag explícito `run_auxiliary_scoring: bool = True` en `run_pipeline` (Cohortes pasa `False`, omitiendo `compute_quantum_score`, `compute_universal_metal_score`, `ejecutar_m5` y `calculate_score_breakdown` — o manteniendo sólo lo requerido por el snapshot). En `compute_quantum_features.py`, verificar `_find_xtb()` **antes** de `EmbedMolecule` y ejecutar en `asyncio.to_thread` para Evaluación individual. | En Cohortes: 0 llamadas a `compute_quantum_score`, 0 bloqueos del event loop, y todos los tests de Evaluación individual siguen en verde. |
| **1.5 Event loop libre en `preflight`/`create_cohort` y listado ligero** | `backend/api/routers/evaluation_cohorts.py`, `backend/services/cohort/repository.py`, `backend/services/cohort/runs.py` | Mover `read_cohort_file` y `build_cohort_preflight` a `await asyncio.to_thread(...)`. Guardar `summary_json` en `CohortORM` al crear y leer sólo `summary_json` en `list_cohorts` (sin cargar `preflight_snapshot_json`). Omitir `"row_seeds"` redundante en `effective_config_json` cuando todas las filas usan `config.seed` (preservando lectura retrocompatible). | Durante un `POST /preflight` de 5,000 filas, `GET /health` responde en < 50 ms. `GET /evaluation/cohorts` con 20 cohortes no deserializa ninguna lista `rows`. |
| **1.6 Eliminar overhead trivial por molécula y arreglar LRU de caché** | `backend/services/docking/vina_service.py`, `backend/services/chemistry/pose_selection.py`, `backend/utils/cache.py`, `backend/services/cohort/execution.py` | 1) Cachear `_source_commit()` (`@lru_cache` o TTL corto). 2) En `vina_service.py:1003`, no reescribir `receptor_snapshot_path` si ya existe y coincide su tamaño/hash. 3) Cachear `PoseSelector` + hashes por `(modelo_path, meta_path, mtime_ns, size)` con lock de inferencia si aplica. 4) Migrar `LocalRuntimeStore` a `OrderedDict` ($O(1)$) con barrido TTL amortizado. 5) Corregir docstring obsoleto de `xgb` en `execution.py:33-38`. | 0 ejecuciones de `git` repetidas, 1 sola escritura de `receptor_snapshot` por corrida, 1 carga de `pose_selector_v06.xgb` por corrida, caché $O(1)$. |

---

### Fase 2 — Rendimiento por molécula y habilitación real de 5,000 moléculas (~1–2 semanas)
**Meta:** Reducir drásticamente el tiempo por molécula en CPU (objetivo: **2.5×–5×** más rápido en escritorio) y preparar API, dossier y frontend para subir el límite del producto de **500 → 5,000 moléculas**.

| Tarea | Archivos objetivo | Cambio técnico concreto | Criterio de aceptación |
|---|---|---|---|
| **2.1 Meeko in-process (eliminar 2 subprocesos Python/mol)** | `backend/services/docking/vina_service.py` (nuevo helper en `services/docking/meeko_inproc.py`) | Llamar a la API Python oficial de Meeko 0.7.1 (`MoleculePreparation`, `PDBQTWriterLegacy`, `PDBQTMolecule`, `RDKitMolCreate`) dentro de `asyncio.to_thread` (o worker pool), conservando exactamente `REMARK SMILES`, `REMARK SMILES IDX`, `REMARK H PARENT` y la exportación SDF. Mantener trazabilidad `prepared_by` explícita y fallback documentado si es necesario. | Prueba de paridad sobre ≥50 ligandos diversos (incl. macrociclos, sales protonadas, quirales): **misma conectividad SDF, mismos `REMARK`, afinidad Vina idéntica dentro de tolerancia** y reducción medida de ~1.5–2.5 s/molécula. |
| **2.2 Worker persistente aislado para PoseBusters** | `backend/services/chemistry/structural_evidence.py` | Sustituir el `spawn` de un proceso hijo nuevo por molécula por un **worker persistente por slot** (comunicado por stdin/stdout JSONL o pipe con plazo de 300 s por molécula). Si una molécula vence el plazo (`4-67`) o el worker muere, matar árbol de procesos y levantar uno fresco; reciclar cada $M$ moléculas (p. ej. 200) para acotar RAM. | Mismo aislamiento ante cuelgues C++ de RDKit (`test_4_67` mata y continúa), eliminando ~1.5–3 s de cold-start Python/PoseBusters/pandas por molécula. |
| **2.3 Paralelismo real de Vina + mapas de rejilla precalculados** | `backend/services/docking/search_policy.py`, `backend/services/docking/vina_service.py`, `backend/services/cohort/execution.py` | 1) Medir empíricamente en 8, 12 y 16 núcleos la ganancia de correr `K` instancias de Vina en paralelo con `--cpu floor(cores/K)` vs `1` instancia con `--cpu 0` (para `ex=8`, en 16 núcleos `K=2, cpu=8` duplica throughput real sin degradar cada búsqueda). 2) Evaluar precomputación única de mapas de rejilla del receptor para la cohorte (vía librería `vina` en Python o mapas temporales reutilizados por la corrida), verificando reproducibilidad frente al CLI actual. | Benchmark medido con velocidad real (mol/min) y prueba de paridad de afinidad/poses frente a Vina 1.2.7 CLI actual (misma semilla, misma caja, mismo PDBQT). |
| **2.4 Paginación en API + virtualización en UI + ZIP en streaming** | `backend/api/routers/evaluation_cohort_runs.py`, `backend/services/cohort/dossier.py`, `backend/services/dossier/package.py`, `frontend/lib/cohorts.ts`, `frontend/app/evaluation/batch/page.tsx` | 1) Añadir endpoints o query params opcionales `offset`/`limit` + filtro `status` para filas de corrida y evidencia (sin romper clientes existentes). 2) Paginar o virtualizar la tabla en `batch/page.tsx`. 3) En `dossier.py:_readme_cohorte`, limitar las semillas impresas a `MAX_PDF_ROWS` remitiendo a `rows.csv`. 4) Construir el ZIP en archivo temporal en disco (`SpooledTemporaryFile`/`NamedTemporaryFile`) y servirlo por streaming. 5) Elevar `MAX_COHORT_ROWS` (500 → 5,000) y `MAX_COHORT_FILE_BYTES` (8 MB → 32 MB) **sólo tras verificar** los puntos anteriores. | Corrida end-to-end de **5,000 moléculas** completa en escritorio, UI fluida a 60 fps, ZIP verificado `VÁLIDO` con `verify_dossier_package.py` y pico de RAM backend < 1.5 GB. |

---

### Fase 3 — Rediseño para gran escala: 50,000 → 500,000 moléculas (requiere decisiones previas del propietario)

> **Advertencia crítica:** Ninguna optimización de Fase 1–2 hará viable acoplar **500,000 moléculas** con Vina 1.2.7 CPU `ex=8` + PoseBusters en 9 poses + 2.5 millones de archivos sueltos en una máquina de escritorio o en Google Colab CPU. Antes de programar Fase 3, el propietario debe cerrar **4 decisiones de producto y ciencia**:

#### Decisión 3.1 — Política científica de embudo para PoseBusters y PoseSelector
- **Problema:** Correr PoseBusters (`dock`, 50 confórmeros/pose) sobre 9 poses × 500,000 moléculas son **225 millones de embeddings ETKDG**.
- **Propuesta:** Introducir un parámetro explícito y congelado en el `run_fingerprint`, p. ej. `physical_validation_budget`: `"all"` (defecto hasta 500/5,000) o `"top_k"` (p. ej. top 500 o top 2,000 por afinidad Vina observada). Las filas fuera del top-$K$ quedan explícitamente marcadas como `stage_status = "not_evaluated"` con razón estable `FUERA_DE_PRESUPUESTO_EMBUDO` y se reflejan en `structural_funnel`.

#### Decisión 3.2 — Motor / estrategia de cribado para 50,000–500,000
Existen tres vías reales (combinables) y cada una exige validación honesta:
- **Vía A — Embudo jerárquico multi-etapa en CPU local (sin introducir motores nuevos):**
  - Etapa 1 (opcional y declarada): filtro fisicoquímico/diversidad explícito con denominadores.
  - Etapa 2: cribado Vina rápido (`exhaustiveness=1` o `2`, `num_poses=1`, mapas precalculados).
  - Etapa 3: re-acoplamiento Vina completo (`exhaustiveness=8`, `num_poses=9`) sobre el top 5–10 % (p. ej. 2,500–25,000 moléculas) + PoseBusters al top-$K$.
  - *Requisito previo:* experimento prerregistrado (estilo `SUP-04`) midiendo cuánta recuperación de activos (EF@1%/5%, recall del top-K) se conserva al filtrar con `ex=1/2` frente a `ex=8`.
- **Vía B — Motor GPU batch validado (p. ej. Uni-Dock) como motor separado:**
  - En una GPU moderna (RTX 4090 / L4 / A100), Uni-Dock evalúa la función de puntuación de Vina a cientos o miles de ligandos por minuto, haciendo viables **50,000–500,000 moléculas en horas**.
  - *Requisito previo (regla `ENG-003` + `core/config.py:98`):* declararlo como motor distinto (`docking_engine="unidock"`), nunca como Vina FP64, y ejecutar un protocolo prerregistrado midiendo concordancia de ranking ($\rho$ de Spearman, EF, PoseBusters) frente a Vina 1.2.7 FP64 (y re-acoplar o verificar el top-$K$ con Vina FP64 si se exige trazabilidad clásica).
- **Vía C — Sharding reproducible para ejecución externa/clúster:**
  - Exportar una cohorte grande en $S$ shards firmados, ejecutar cada shard en máquinas/nodos independientes y consolidar resultados verificando que todos los shards comparten `receptor_sha256` y configuración efectiva.

#### Decisión 3.3 — Arquitectura de almacenamiento a 50k–500k
- No escribir 5 archivos individuales por molécula (2.5M archivos) ni incrustar `preflight.rows` (200 MB) como una sola columna JSON en `cohorts`:
  - Normalizar las filas de preflight en una tabla `cohort_source_rows` (en lugar de un blob JSON gigante en `cohorts.preflight_snapshot_json`) y guardar el archivo fuente en almacenamiento content-addressed en disco en vez de BLOB SQLite para archivos > 10 MB.
  - En corridas masivas, almacenar por defecto en SQLite sólo la tabla compacta de resultados por fila (afinidad, estado, semilla observada, métricas básicas) y conservar archivos de poses SDF únicamente para el top-$K$ (o empaquetados en contenedores `.sdf.zst` / SQLite por corrida), evitando inflar `moldesign_local.db` a 100 GB.

#### Decisión 3.4 — Destino del Batch histórico (`backend/api/routers/batch.py`)
- Retomar la decisión pendiente de `docs/auditorias/lotes-frente-a-evaluacion-2026-11-15.md`: retirar o congelar explícitamente `/evaluation/batch` para no duplicar esfuerzos ni mantener una superficie heredada con `MAX = 500` y estado en memoria.

---

## 5. Plan de verificación y pruebas para el equipo ejecutor

### 5.1 Suite de regresión existente (debe permanecer 100 % verde tras cada PR)
Backend:
- `backend/tests/test_cohort_preflight.py`
- `backend/tests/test_cohort_preflight_api.py`
- `backend/tests/test_cohort_persistence.py`
- `backend/tests/test_cohort_execution.py`
- `backend/tests/test_cohort_evidence.py`
- `backend/tests/test_cohort_denominadores.py`
- `backend/tests/test_cohort_dossier_api.py`
- `backend/tests/test_cohort_dossier_pdf_sin_marcado_visible.py`
- `backend/tests/test_cohort_qa_sol.py`
- `backend/tests/test_cohort_semilla_efectiva.py`
- `backend/tests/test_cohort_task_id.py`
- `backend/tests/test_cohort_tautomero.py`
- `backend/tests/test_cohorte_registra_el_modo_del_receptor.py`
- `backend/tests/test_limite_fisico_del_lote.py`
- `backend/tests/test_pdf_cohorte_sin_castellano_en_ingles.py`
- `backend/tests/test_sar_cohorte_explicita.py`

Frontend:
- `frontend/app/evaluation/batch/__tests__/cohortes.test.tsx`
- `frontend/e2e/lotes-limites.spec.ts`

### 5.2 Pruebas nuevas obligatorias por fase
1. **Concurrencia y FDs (Fase 1.1):** Test con 5,000 filas (evaluador doble rápido) verificando que `execute_run` completa con `workers=4` sin superar un techo constante de hilos/conexiones abiertas ni lanzar `OperationalError`.
2. **Sondeo ligero y chunking SQLite (Fase 1.2–1.3):**
   - Verificar mediante conteo de queries SQLAlchemy que `GET /cohort-runs/{id}` **no consulta `evaluation_runs.snapshot_json`** en corridas v31+.
   - Verificar que `collect_rows` funciona con **35,000+ filas** en SQLite real sin `too many SQL variables` y en tiempo lineal $O(N)$.
3. **Retrocompatibilidad (Fase 1.2, 1.5):** Cargar una corrida congelada con esquema v30 (sin `task_id` en `cohort_run_rows`, sin `summary_json` en `cohorts`, con `row_seeds` en `effective_config_json`) y verificar que `GET /cohorts`, `GET /cohort-runs/{id}`, `GET /evidence`, PDF y ZIP siguen devolviendo exactamente lo mismo.
4. **No-bloqueo del event loop (Fase 1.4–1.5):** Lanzar `POST /preflight` con 5,000 filas en paralelo a pings periódicos a `/health` y afirmar latencia máxima de `/health` < 100 ms. Confirmar que `compute_quantum_score` no se invoca durante una corrida de cohorte.
5. **Paridad científica de Meeko in-process y paralelismo Vina (Fase 2.1–2.3):** Comparar sobre ≥50 moléculas reales (incl. `8T69` y `7E2Y`) las poses SDF, bloques PDBQT, `REMARK SMILES IDX`, veredictos PoseBusters y afinidades Vina entre el código actual y el optimizado.
6. **Integridad de paquete verificable (Fase 2.4):** Exportar el ZIP de una corrida grande y pasar `python scripts/verify_dossier_package.py <paquete.zip>` con código de salida `0` (`VÁLIDO`).

---

## 6. Anexo — Recursos de simulación disponibles (sin tocar el repositorio)

Para perfilar el comportamiento actual o validar los cambios al terminar Fase 1 y Fase 2, ya quedó generado en `dist/colab_batch/` (directorio ignorado por Git):

- `dist/colab_batch/simulacion_batch_500_moldesign.ipynb` — cuaderno de 8 celdas con micro-perfilador por sub-etapa, telemetría de latencia de sondeo / RSS / FDs / hilos / SQLite, 18 aserciones de auditoría (incluyendo cruce independiente de ROC-AUC con `scikit-learn` y `verify_dossier_package.py`) y respaldo atómico con `resume`.
- `dist/colab_batch/moldesign_batch500_colab_bundle.zip` — snapshot autocontenido (3.4 MB) con el backend actual, `7E2Y.pdb`, `8T69.pdb`, `pose_selector_v06`, `server_colab.py` y 5 CSVs reales verificados (`piloto_20` y `completo_500` para `7E2Y` y `8T69`, más `501` filas de guardrail).
- `dist/colab_batch/construir_kit_batch500.py` — script reproducible para regenerar el bundle tras aplicar las mejoras de Fase 1 y Fase 2 y medir el antes vs. después con los mismos datasets exactos.
