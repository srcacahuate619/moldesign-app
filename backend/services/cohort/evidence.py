"""
Resumen científico de una corrida de cohorte: cobertura, evidencia y métricas.

# Qué es «evidencia» aquí

Lo que la corrida produjo de verdad, con sus denominadores a la vista: cuántas
filas traía el archivo, cuántas entraron, cuántas moléculas únicas se acoplaron,
cuántas fallaron y cuántas se abstuvieron. **No es un ranking de candidatos.**

La única magnitud científica que se publica por molécula es la **afinidad Vina
observada**. Se llama exactamente así en todo el producto —API, PDF e interfaz—
porque nombrarla «mejor», «probabilidad» o «éxito» convertiría una energía de
acoplamiento en una predicción de actividad, que es la afirmación que este
producto existe para no hacer.

`total_score` no aparece como conclusión en ninguna superficie de cohorte.

# Métricas etiquetadas: se abstienen por defecto

EF y ROC-AUC sólo se calculan cuando se cumplen TODAS las condiciones. Si falta
una, el resultado es `not_evaluated` con una razón estable — nunca un número
aproximado. Una métrica calculada sobre 4 moléculas, o sobre etiquetas que se
contradicen, es peor que no tener métrica: parece un resultado.

Y aunque se calculen, **no son validación prospectiva**. Miden si el
acoplamiento ordenó las etiquetas que ya venían en el archivo. Eso es un
diagnóstico retrospectivo del protocolo, no evidencia de que el método
encuentre fármacos.
"""

from __future__ import annotations

import math
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.models import (
    CohortORM,
    CohortRunORM,
    CohortRunRowORM,
    EvaluationResultORM,
    EvaluationRunORM,
    MoleculeORM,
    TargetORM,
)
from services.cohort import execution as ex

#: Contrato de este resumen. Viaja en el JSON y en el paquete.
EVIDENCE_CONTRACT = "cohort_evidence/v1"

#: Mínimo de moléculas únicas etiquetadas para que una métrica signifique algo.
#: Por debajo, el intervalo de confianza cubre casi todo el rango posible y el
#: número sólo aporta autoridad falsa.
MIN_N_FOR_METRICS = 10

#: Fracciones de enriquecimiento que se intentan. Sólo se reportan las que
#: seleccionan al menos una molécula y menos que todas.
EF_FRACTIONS = (0.01, 0.05, 0.10)

#: El único orden que esta superficie ofrece, y su nombre EXACTO.
SORT_BY_OBSERVED_AFFINITY = "afinidad_vina_observada"


# ── Razones de abstención (estables) ─────────────────────────────────

SIN_ETIQUETAS = "SIN_ETIQUETAS"
SIN_POSITIVOS = "SIN_POSITIVOS"
SIN_NEGATIVOS = "SIN_NEGATIVOS"
MUESTRA_INSUFICIENTE = "MUESTRA_INSUFICIENTE"
SIN_AFINIDAD = "SIN_AFINIDAD"
ETIQUETAS_EN_CONFLICTO = "ETIQUETAS_EN_CONFLICTO"
CORRIDA_NO_TERMINAL = "CORRIDA_NO_TERMINAL"

METRIC_ABSTENTION_REASONS = (
    SIN_ETIQUETAS,
    SIN_POSITIVOS,
    SIN_NEGATIVOS,
    MUESTRA_INSUFICIENTE,
    SIN_AFINIDAD,
    ETIQUETAS_EN_CONFLICTO,
    CORRIDA_NO_TERMINAL,
)


def _observed_affinity(resultado: EvaluationResultORM | None) -> float | None:
    """
    La afinidad que Vina observó. `None` si la corrida no la registró.

    No se sustituye por cero ni por un valor «neutro»: un cero se leería como
    una afinidad medida de 0 kcal/mol, que es una afirmación, no una ausencia.
    """
    if resultado is None:
        return None
    valor = getattr(resultado, "affinity_kcal", None)
    if valor is None:
        return None
    try:
        numero = float(valor)
    except (TypeError, ValueError):
        return None
    return numero if math.isfinite(numero) else None


#: Tamaño máximo de bloque para cláusulas SQL `IN (...)` en SQLite (evita
#: superar `SQLITE_MAX_VARIABLE_NUMBER` en corridas de >32 766 filas).
_SQLITE_IN_CHUNK_SIZE = 500

#: Cofactores que el ligando no desplaza: retirarlos junto al sitio bloquea la
#: preparación (espejo de `services/dossier/preparacion.py`).
_COFACTORES_NO_DESPLAZABLES = frozenset({"HEM", "HEC", "FAD", "FMN", "NAP", "SF4", "FES", "F3S"})


def _normalize_sha256(valor: Any) -> str | None:
    if not isinstance(valor, str):
        return None
    limpio = valor.strip().lower()
    if limpio.startswith("sha256:"):
        limpio = limpio[len("sha256:"):].strip()
    return limpio or None


async def collect_rows(
    db: AsyncSession, run_id: uuid.UUID
) -> tuple[list[CohortRunRowORM], dict[uuid.UUID, EvaluationResultORM]]:
    """
    Filas de la corrida y sus resultados, buscados **por `result_id`**.

    Nunca por «el resultado más reciente de esta molécula»: dos corridas de la
    misma cohorte, o una molécula compartida con una evaluación individual,
    harían que esa búsqueda devolviera el resultado de otra ejecución y la
    evidencia describiría algo que no ocurrió.
    """
    filas = list(
        (
            await db.execute(
                select(CohortRunRowORM)
                .where(CohortRunRowORM.run_id == run_id)
                .order_by(CohortRunRowORM.source_row_index.asc())
            )
        )
        .scalars()
        .all()
    )
    ids = {fila.result_id for fila in filas if fila.result_id}
    if not ids:
        return filas, {}
    corrida = await db.get(CohortRunORM, run_id)
    if corrida is None:
        return filas, {}
    owner = corrida.user_id

    encontrados: dict[uuid.UUID, Any] = {}
    ids_lista = list(ids)
    for inicio in range(0, len(ids_lista), _SQLITE_IN_CHUNK_SIZE):
        lote = ids_lista[inicio : inicio + _SQLITE_IN_CHUNK_SIZE]
        snapshots = (
            (
                await db.execute(
                    select(EvaluationRunORM)
                    .join(MoleculeORM, EvaluationRunORM.molecule_id == MoleculeORM.id)
                    .where(
                        EvaluationRunORM.id.in_(lote),
                        MoleculeORM.user_id == owner,
                    )
                )
            )
            .scalars()
            .all()
        )
        for r in snapshots:
            encontrados[r.id] = SimpleNamespace(
                **{**dict(r.snapshot_json or {}), "task_id": r.task_id, "molecule_id": r.molecule_id}
            )

    faltantes = list(ids.difference(encontrados))
    if faltantes:
        # Compatibilidad con filas creadas antes de schema v11.
        for inicio in range(0, len(faltantes), _SQLITE_IN_CHUNK_SIZE):
            lote = faltantes[inicio : inicio + _SQLITE_IN_CHUNK_SIZE]
            resultados = (
                (
                    await db.execute(
                        select(EvaluationResultORM)
                        .join(MoleculeORM, EvaluationResultORM.molecule_id == MoleculeORM.id)
                        .where(
                            EvaluationResultORM.id.in_(lote),
                            MoleculeORM.user_id == owner,
                        )
                    )
                )
                .scalars()
                .all()
            )
            for r in resultados:
                encontrados[r.id] = r

    valid_pairs = {
        (f.result_id, f.molecule_id)
        for f in filas
        if f.result_id is not None
    }
    return filas, {
        rid: result
        for rid, result in encontrados.items()
        if (rid, result.molecule_id) in valid_pairs
    }


def build_coverage(
    run: CohortRunORM,
    filas: list[CohortRunRowORM],
    resultados: dict[uuid.UUID, EvaluationResultORM] | None = None,
) -> dict[str, Any]:
    """
    Cobertura con denominadores EXPLÍCITOS.

    `source_rows` es lo que traía el archivo; `eligible_rows` lo que entró como
    trabajo. La diferencia son las filas que el preflight declaró no elegibles y
    que nunca iban a ejecutarse — y siguen contando, porque desaparecer del
    denominador es cómo una cobertura del 60 % se presenta como del 100 %.
    """
    por_estado: dict[str, int] = {}
    for fila in filas:
        por_estado[fila.status] = por_estado.get(fila.status, 0) + 1

    # Moléculas ÚNICAS que se acoplaron de verdad: las filas que ejecutaron,
    # sin contar las que reutilizaron el resultado de otra.
    unicas = {
        fila.canonical_smiles
        for fila in filas
        if fila.reused_from_row is None and fila.status == ex.ROW_COMPLETED
    }

    total_archivo = int(run.total_rows or 0)
    elegibles = int(run.eligible_rows or 0)
    completadas = por_estado.get(ex.ROW_COMPLETED, 0)
    reutilizadas = por_estado.get(ex.ROW_DUPLICATE_REUSED, 0)

    # ── Denominadores estructurales, dichos en voz alta ─────────────
    #
    # Cada embudo tiene su propio denominador y ninguno se hereda del anterior
    # sin decirlo. «5 poses válidas» no significa nada si no se sabe sobre
    # cuántas se midió: una cobertura del 100% sobre 2 de 40 moléculas es una
    # cobertura del 5% del trabajo, y presentarla como completa sería mentir
    # por omisión del denominador.
    resultados = resultados or {}
    con_poses = 0
    seleccionables = 0
    fisicamente_evaluadas = 0
    por_veredicto = {"passed": 0, "failed": 0, "review": 0, "not_evaluated": 0}
    selector = {"selected": 0, "abstained": 0, "unavailable": 0, "error": 0}

    for fila in filas:
        resultado = resultados.get(fila.result_id) if fila.result_id else None
        if resultado is None:
            continue
        poses = getattr(resultado, "docking_poses", None) or []
        if poses:
            con_poses += 1
        # Seleccionable = el selector TENÍA con qué opinar (dos poses o más).
        # No es lo mismo que «el selector opinó»: eso lo cuenta `selector`.
        if len(poses) > 1:
            seleccionables += 1

        evidencia_fisica = getattr(resultado, "structural_evidence", None)
        estado = (evidencia_fisica or {}).get("stage_status") if isinstance(evidencia_fisica, dict) else None
        if estado in por_veredicto:
            por_veredicto[estado] += 1
            if estado != "not_evaluated":
                fisicamente_evaluadas += 1
        else:
            por_veredicto["not_evaluated"] += 1

        seleccion = getattr(resultado, "pose_selection", None)
        estado_sel = (seleccion or {}).get("status") if isinstance(seleccion, dict) else None
        selector[estado_sel if estado_sel in selector else "unavailable"] += 1

    # ── Exclusiones con su causa ────────────────────────────────────
    # Una molécula que no llegó al final no desaparece: se cuenta y se dice por
    # qué. Esconderlas dejaría un informe que sólo habla de lo que salió bien.
    exclusiones: dict[str, int] = {}
    for fila in filas:
        if fila.status in (ex.ROW_COMPLETED, ex.ROW_DUPLICATE_REUSED):
            continue
        causa = fila.error_code or fila.status or "sin_causa_registrada"
        exclusiones[str(causa)] = exclusiones.get(str(causa), 0) + 1
    no_elegibles = max(total_archivo - elegibles, 0)
    if no_elegibles:
        exclusiones["no_elegible_en_preflight"] = (
            exclusiones.get("no_elegible_en_preflight", 0) + no_elegibles
        )

    return {
        "source_rows": total_archivo,
        "eligible_rows": elegibles,
        "not_eligible_rows": max(total_archivo - elegibles, 0),
        "unique_molecules_executed": len(unicas),
        "completed_rows": completadas,
        "failed_rows": por_estado.get(ex.ROW_FAILED, 0),
        "not_evaluated_rows": por_estado.get(ex.ROW_NOT_EVALUATED, 0),
        "duplicate_reused_rows": reutilizadas,
        "pending_rows": por_estado.get(ex.ROW_PENDING, 0),
        "running_rows": por_estado.get(ex.ROW_RUNNING, 0),
        "interrupted_rows": por_estado.get(ex.ROW_INTERRUPTED, 0),
        "cancelled_rows": por_estado.get(ex.ROW_CANCELLED, 0),
        # ── Embudo estructural, con el denominador de cada escalón ──
        "structural_funnel": {
            "input_rows": total_archivo,
            "eligible_rows": elegibles,
            "executed_rows": completadas + reutilizadas,
            "rows_with_poses": con_poses,
            "selectable_rows": seleccionables,
            "physically_evaluated_rows": fisicamente_evaluadas,
            "physical_verdicts": dict(por_veredicto),
            "selector_states": dict(selector),
            "note": (
                "Cada escalón se cuenta sobre el archivo COMPLETO, no sobre el escalón "
                "anterior. Un veredicto físico sólo cuenta como evaluado si la etapa emitió "
                "uno: `not_evaluated` describe al validador, nunca a la molécula, y no es "
                "evidencia negativa."
            ),
        },
        # Qué quedó fuera y por qué. Ninguna fila desaparece del recuento.
        "exclusions": {
            "total": sum(exclusiones.values()),
            "by_cause": dict(sorted(exclusiones.items())),
        },
        # Los denominadores, dichos en voz alta y no derivados por el lector.
        "denominators": {
            "eligible_over_source": {
                "numerator": elegibles,
                "denominator": total_archivo,
                "value": round(elegibles / total_archivo, 6) if total_archivo else None,
            },
            "resolved_over_eligible": {
                "numerator": completadas + reutilizadas,
                "denominator": elegibles,
                "value": (
                    round((completadas + reutilizadas) / elegibles, 6) if elegibles else None
                ),
            },
        },
    }


def _motivos_especie_smiles(
    smiles: str, cache_motivos: dict[str, list[dict[str, str]]]
) -> list[dict[str, str]]:
    if smiles in cache_motivos:
        return list(cache_motivos[smiles])
    try:
        from chem.especie_en_revision import motivos_de_revision

        hallados = [{"code": m.codigo, "reason": m.texto} for m in motivos_de_revision(smiles)]
    except Exception:  # noqa: BLE001 — sin RDKit no se fabrican motivos
        hallados = []
    cache_motivos[smiles] = hallados
    return list(hallados)


def _extract_docked_species(
    resultado: Any, cache_motivos: dict[str, list[dict[str, str]]]
) -> dict[str, Any] | None:
    """Extrae la especie acoplada y sus motivos de revisión desde `ligand_state`.

    Si la fila es histórica o no acopló (sin `ligand_state`), devuelve `None`:
    nunca fabrica una especie desde `canonical_smiles`.
    """
    ligand_state = getattr(resultado, "ligand_state", None) if resultado is not None else None
    if not isinstance(ligand_state, dict):
        return None
    if not any(
        ligand_state.get(k) is not None
        for k in ("smiles_acoplado", "protonacion", "carga_formal_neta")
    ):
        return None

    docked_smiles_raw = ligand_state.get("smiles_acoplado")
    docked_smiles = str(docked_smiles_raw).strip() if isinstance(docked_smiles_raw, str) and docked_smiles_raw.strip() else None

    charge_raw = ligand_state.get("carga_formal_neta")
    charge = int(charge_raw) if isinstance(charge_raw, int) and not isinstance(charge_raw, bool) else None

    protonacion = ligand_state.get("protonacion") if isinstance(ligand_state.get("protonacion"), dict) else {}
    ph_raw = protonacion.get("ph")
    ph = float(ph_raw) if isinstance(ph_raw, (int, float)) and not isinstance(ph_raw, bool) and math.isfinite(float(ph_raw)) else None
    seleccion = protonacion.get("seleccion") if isinstance(protonacion.get("seleccion"), dict) else {}

    tautomeria = ligand_state.get("tautomeria") if isinstance(ligand_state.get("tautomeria"), dict) else {}
    tautomer_mode = tautomeria.get("modo") if isinstance(tautomeria.get("modo"), str) else None

    review_reasons: list[dict[str, str]] = []
    seen_codes: set[str] = set()

    def _add_reason(code: str, reason: str) -> None:
        if code not in seen_codes:
            seen_codes.add(code)
            review_reasons.append({"code": code, "reason": reason})

    if docked_smiles:
        for item in _motivos_especie_smiles(docked_smiles, cache_motivos):
            _add_reason(item["code"], item["reason"])

    if seleccion.get("revision_biguanida"):
        _add_reason(
            "revision_biguanida",
            "Monocatión de biguanida en revisión por datos experimentales discrepantes cerca de pH fisiológico.",
        )
    if seleccion.get("clases_sin_pka"):
        _add_reason(
            "clases_sin_pka",
            "Contiene un grupo químico sin pKa verificado en la tabla; la población no está determinada.",
        )
    if seleccion.get("quimica_resuelta") is False and not review_reasons:
        _add_reason(
            "quimica_no_resuelta",
            "La selección es reproducible, pero la población del microestado no quedó establecida por una constante química verificada.",
        )
    if protonacion.get("aplicada") is False and protonacion.get("motivo"):
        _add_reason(
            "protonacion_no_aplicada",
            str(protonacion["motivo"]),
        )

    if review_reasons:
        status = "review"
    elif docked_smiles is not None:
        status = "recorded"
    else:
        status = "not_available"

    return {
        "status": status,
        "docked_smiles": docked_smiles,
        "ph": ph,
        "charge": charge,
        "tautomer_mode": tautomer_mode,
        "review_reasons": review_reasons,
    }


def build_docked_species_summary(evidencia: list[dict[str, Any]]) -> dict[str, Any]:
    """Resumen de cohorte sobre especies acopladas y motivos de revisión."""
    evaluated = 0
    recorded = 0
    review = 0
    unavailable = 0
    by_code: dict[str, int] = {}
    rows_in_review: list[dict[str, Any]] = []

    for entrada in evidencia:
        ds = entrada.get("docked_species")
        if not isinstance(ds, dict) or ds.get("status") not in ("recorded", "review"):
            unavailable += 1
            continue
        evaluated += 1
        if ds["status"] == "review":
            review += 1
            reasons = [r for r in (ds.get("review_reasons") or []) if isinstance(r, dict)]
            codes: list[str] = []
            for r in reasons:
                code = str(r.get("code") or "")
                if code:
                    codes.append(code)
                    by_code[code] = by_code.get(code, 0) + 1
            rows_in_review.append(
                {
                    "source_row_index": entrada["source_row_index"],
                    "source_name": entrada.get("source_name"),
                    "docked_smiles": ds.get("docked_smiles"),
                    "ph": ds.get("ph"),
                    "charge": ds.get("charge"),
                    "codes": codes,
                    "review_reasons": reasons,
                }
            )
        else:
            recorded += 1

    rows_in_review.sort(key=lambda r: int(r["source_row_index"]))
    return {
        "total_rows": len(evidencia),
        "evaluated_rows": evaluated,
        "recorded_rows": recorded,
        "review_rows": review,
        "unavailable_rows": unavailable,
        "review_by_code": dict(sorted(by_code.items())),
        "rows_in_review": rows_in_review,
    }


def build_molecule_evidence(
    filas: list[CohortRunRowORM], resultados: dict[uuid.UUID, EvaluationResultORM],
    *, effective_config: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Una entrada por FILA del trabajo. Ninguna se resume ni se agrupa."""
    from services.chemistry.pose_selection import pose_selection_para_lectura

    evidencia: list[dict[str, Any]] = []
    frozen = effective_config or {}
    row_seeds = frozen.get("row_seeds") if isinstance(frozen.get("row_seeds"), dict) else None
    por_indice = {f.source_row_index: f for f in filas}
    motivos_cache: dict[str, list[dict[str, str]]] = {}

    for fila in filas:
        resultado = resultados.get(fila.result_id) if fila.result_id else None
        if resultado is not None and str(getattr(resultado, "molecule_id", fila.molecule_id)) != str(fila.molecule_id):
            resultado = None
        afinidad = _observed_affinity(resultado)
        # Una fila que reutiliza hereda la afinidad de la que acopló: es la
        # misma molécula y el mismo cálculo, no uno nuevo.
        if afinidad is None and fila.reused_from_row is not None:
            hermana = por_indice.get(fila.reused_from_row)
            if hermana is not None and hermana.result_id:
                resultado = resultados.get(hermana.result_id)
                if resultado is not None and str(getattr(resultado, "molecule_id", fila.molecule_id)) != str(fila.molecule_id):
                    resultado = None
                afinidad = _observed_affinity(resultado)
        seed = row_seeds.get(str(fila.source_row_index), frozen.get("seed")) if row_seeds is not None else frozen.get("seed")
        # No se infiere una semilla nueva al leer historia. Se exporta también
        # la observada en el resultado exacto, si se conservó.
        observed_seed = getattr(resultado, "vina_random_seed", None) if resultado else None
        legacy_zero = frozen.get("seed") == 0
        seed_valid = isinstance(seed, int) and not isinstance(seed, bool) and seed > 0 and not legacy_zero
        evidencia.append(
            {
                "source_row_index": fila.source_row_index,
                "effective_vina_seed": seed if seed_valid else None,
                "observed_vina_seed": observed_seed,
                "seed_origin": frozen.get("seed_origin", "recorded" if seed_valid else "unknown"),
                "seed_status": (
                    "not_reconstructible" if legacy_zero else
                    "mismatch" if seed_valid and observed_seed is not None and seed != observed_seed else
                    "frozen" if seed_valid else "unknown"
                ),
                "source_name": fila.source_name,
                "canonical_smiles": fila.canonical_smiles,
                "status": fila.status,
                # El nombre es el contrato: es lo que Vina observó, no una
                # predicción de actividad ni una probabilidad.
                "observed_vina_affinity_kcal_mol": afinidad,
                "molecule_id": str(fila.molecule_id) if fila.molecule_id else None,
                "result_id": str(fila.result_id) if fila.result_id else None,
                "task_id": getattr(resultado, "task_id", None) if resultado else None,
                "active_label": fila.active_label,
                "control_role": fila.control_role,
                "duplicate_of_row": fila.duplicate_of_row,
                "reused_from_row": fila.reused_from_row,
                "error_code": fila.error_code,
                "error_detail": fila.error_detail,
                "docked_species": _extract_docked_species(resultado, motivos_cache),
                # La evidencia geometrica/fisica de ESTA ejecucion, tal como la
                # persistio la etapa estructural. Viaja por referencia al mismo
                # `result_id`, asi que no se recalcula ni se puede desincronizar.
                # `None` significa que la evaluacion es anterior a la etapa: no
                # evaluada, nunca una pose invalida.
                "structural_evidence": (
                    getattr(resultado, "structural_evidence", None) if resultado else None
                ),
                # La recomendacion del selector de pose de ESTA ejecucion, por
                # el mismo `result_id`. Nunca `None`: una fila anterior a la
                # etapa —o una que no llego a acoplar— abre como `unavailable`
                # con su razon, y con Vina top-1 declarado como fallback. Un
                # `null` obligaria a cada lector a decidir si el selector no
                # existia, se abstuvo o fallo, que no son lo mismo.
                #
                # Se LEE lo persistido: aqui no se ejecuta el selector, asi que
                # una cohorte no puede discrepar del caso sobre la misma pose.
                "pose_selection": pose_selection_para_lectura(
                    getattr(resultado, "pose_selection", None) if resultado else None
                ),
            }
        )
    return evidencia


def sort_by_observed_affinity(evidencia: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Ordena por afinidad Vina observada, la más negativa primero.

    Es un ORDEN, no un veredicto. Las filas sin afinidad van al final y
    conservan su estado: no se les asigna un valor para poder colocarlas.
    """
    con_valor = [e for e in evidencia if e["observed_vina_affinity_kcal_mol"] is not None]
    sin_valor = [e for e in evidencia if e["observed_vina_affinity_kcal_mol"] is None]
    con_valor.sort(key=lambda e: e["observed_vina_affinity_kcal_mol"])
    return [*con_valor, *sin_valor]


# ── Métricas etiquetadas ─────────────────────────────────────────────


def _abstencion(razon: str, mensaje: str, **extra: Any) -> dict[str, Any]:
    return {
        "status": "not_evaluated",
        "reason_code": razon,
        "reason": mensaje,
        "roc_auc": None,
        "enrichment_factors": [],
        **extra,
    }


def build_labeled_metrics(
    evidencia: list[dict[str, Any]], *, run_status: str
) -> dict[str, Any]:
    """
    EF y ROC-AUC, o una abstención con razón estable. Nunca un número a medias.

    # Política, en el orden en que se aplica

    1. **La corrida tiene que haber terminado.** Métricas sobre una corrida a
       medias medirían el orden en que el planificador despachó, no la química.
    2. **Una molécula canónica cuenta UNA vez.** Los duplicados no inflan: si el
       archivo trae la misma molécula diez veces, sigue siendo una observación.
    3. **Los controles se reportan aparte**, fuera de la población de la métrica.
       Un control de referencia positivo, metido en la población, sube el
       enriquecimiento sin decir nada sobre la cohorte.
    4. **Etiquetas en conflicto abstienen.** Si dos filas de la misma molécula
       canónica dicen `active=1` y `active=0`, no se elige una: no sabemos cuál
       es y elegir sería inventar la respuesta.
    5. Hacen falta positivos, negativos, afinidad y tamaño suficiente.
    """
    if run_status not in (
        ex.RUN_COMPLETED,
        ex.RUN_COMPLETED_WITH_EXCEPTIONS,
        ex.RUN_FAILED,
        ex.RUN_CANCELLED,
    ):
        return _abstencion(
            CORRIDA_NO_TERMINAL,
            "La corrida todavía no ha terminado. Una métrica sobre una corrida a "
            "medias mediría el orden de despacho, no el acoplamiento.",
            n_total=0,
            n_positive=0,
            n_negative=0,
            coverage=None,
            controls=[],
        )

    # ── Controles, aparte ────────────────────────────────────────────
    controles = [
        {
            "source_row_index": e["source_row_index"],
            "source_name": e["source_name"],
            "canonical_smiles": e["canonical_smiles"],
            "control_role": e["control_role"],
            "active_label": e["active_label"],
            "status": e["status"],
            "observed_vina_affinity_kcal_mol": e["observed_vina_affinity_kcal_mol"],
        }
        for e in evidencia
        if e["control_role"] != "none"
    ]
    poblacion = [e for e in evidencia if e["control_role"] == "none"]

    # ── Una molécula canónica, una observación ───────────────────────
    por_canonico: dict[str, dict[str, Any]] = {}
    etiquetas: dict[str, set[bool]] = {}
    for e in poblacion:
        canonico = e["canonical_smiles"]
        if e["active_label"] is not None:
            etiquetas.setdefault(canonico, set()).add(bool(e["active_label"]))
        previo = por_canonico.get(canonico)
        # Se conserva la observación que TIENE afinidad; entre dos con afinidad,
        # la primera del archivo. No se promedian: es el mismo cálculo repetido,
        # no dos medidas independientes.
        if previo is None or (
            previo["observed_vina_affinity_kcal_mol"] is None
            and e["observed_vina_affinity_kcal_mol"] is not None
        ):
            por_canonico[canonico] = e

    en_conflicto = sorted(c for c, valores in etiquetas.items() if len(valores) > 1)
    if en_conflicto:
        return _abstencion(
            ETIQUETAS_EN_CONFLICTO,
            f"{len(en_conflicto)} molécula(s) canónica(s) llevan etiquetas `active` "
            "contradictorias en distintas filas. No se elige una por el usuario.",
            n_total=len(por_canonico),
            n_positive=0,
            n_negative=0,
            coverage=None,
            controls=controles,
            conflicting_molecules=en_conflicto[:20],
        )

    # La afinidad y la etiqueta pueden venir de filas distintas del mismo
    # canónico. Una etiqueta explícita única no se pierde por el orden del CSV.
    for canonico, valores in etiquetas.items():
        por_canonico[canonico] = {
            **por_canonico[canonico],
            "active_label": next(iter(valores)),
        }
    etiquetadas = [
        e for e in por_canonico.values() if e["active_label"] is not None
    ]
    if not etiquetadas:
        # Los controles se apartan de la población. Si sólo ellos llevan etiqueta,
        # decir «la cohorte no declara etiquetas» era falso (QA de 1.0.2, B04).
        solo_controles = any(c["active_label"] is not None for c in controles)
        return _abstencion(
            SIN_ETIQUETAS,
            "Las únicas moléculas con etiqueta `active` son controles, y los controles no "
            "entran en la métrica: no queda población etiquetada contra la que medir "
            "enriquecimiento."
            if solo_controles else
            "La cohorte no declara etiquetas `active`. Sin etiquetas no hay nada "
            "contra lo que medir enriquecimiento.",
            n_total=len(por_canonico),
            n_positive=0,
            n_negative=0,
            coverage=None,
            controls=controles,
        )

    con_afinidad = [
        e for e in etiquetadas if e["observed_vina_affinity_kcal_mol"] is not None
    ]
    cobertura = round(len(con_afinidad) / len(etiquetadas), 6) if etiquetadas else None
    positivos = [e for e in con_afinidad if e["active_label"] is True]
    negativos = [e for e in con_afinidad if e["active_label"] is False]

    base = {
        "n_total": len(con_afinidad),
        "n_positive": len(positivos),
        "n_negative": len(negativos),
        "n_labeled_molecules": len(etiquetadas),
        "coverage": cobertura,
        "excluidos": {
            "activos": sum(e["active_label"] is True for e in etiquetadas
                           if e["observed_vina_affinity_kcal_mol"] is None),
            "inactivos": sum(e["active_label"] is False for e in etiquetadas
                             if e["observed_vina_affinity_kcal_mol"] is None),
            "motivo": "sin_afinidad_observada",
        },
        "controls": controles,
    }

    if not con_afinidad:
        return _abstencion(
            SIN_AFINIDAD,
            "Ninguna molécula etiquetada tiene afinidad Vina observada.",
            **base,
        )
    if not positivos:
        return _abstencion(SIN_POSITIVOS, "No hay ninguna molécula etiquetada como activa.", **base)
    if not negativos:
        return _abstencion(SIN_NEGATIVOS, "No hay ninguna molécula etiquetada como inactiva.", **base)
    if len(con_afinidad) < MIN_N_FOR_METRICS:
        return _abstencion(
            MUESTRA_INSUFICIENTE,
            f"Sólo hay {len(con_afinidad)} moléculas etiquetadas con afinidad; el mínimo "
            f"para que la métrica signifique algo es {MIN_N_FOR_METRICS}.",
            **base,
        )

    # ── Cálculo ──────────────────────────────────────────────────────
    # Mejor = más negativo. Se ordena ascendente por afinidad.
    ordenadas = sorted(con_afinidad, key=lambda e: e["observed_vina_affinity_kcal_mol"])
    n = len(ordenadas)
    n_pos = len(positivos)
    tasa_base = n_pos / n

    from scoring.enriquecimiento import ef_fraccional, roc_auc_midrank

    scores = [-float(e["observed_vina_affinity_kcal_mol"]) for e in ordenadas]
    labels = [e["active_label"] is True for e in ordenadas]
    roc_auc = round(roc_auc_midrank(scores, labels), 6)

    factores = []
    for fraccion in EF_FRACTIONS:
        if n * fraccion < 1 or math.ceil(n * fraccion) >= n:
            continue
        ef, aciertos, k = ef_fraccional(scores, labels, fraccion)
        factores.append({
            "fraction": fraccion,
            "n_selected": k,
            "n_actives_selected": round(aciertos, 6),
            "value": round(ef, 6) if ef is not None else None,
        })

    return {
        "status": "evaluated",
        "reason_code": None,
        "reason": None,
        "roc_auc": roc_auc,
        "enrichment_factors": factores,
        "base_rate": round(tasa_base, 6),
        # La frase va DENTRO de la métrica, no en una nota al pie que se pierde
        # al copiar el JSON a otro sitio.
        "interpretation_limit": (
            "Mide si el acoplamiento ordenó las etiquetas que ya venían en el archivo. "
            "Es un diagnóstico retrospectivo del protocolo sobre ESTA cohorte; no es "
            "validación prospectiva ni evidencia de que el método encuentre fármacos."
        ),
        **base,
    }


# ── Ensamblado ───────────────────────────────────────────────────────


def _iso(valor: Any) -> str | None:
    if valor is None:
        return None
    if isinstance(valor, str):
        return valor
    if isinstance(valor, datetime):
        if valor.tzinfo is None:
            return valor.replace(tzinfo=timezone.utc).isoformat()
        return valor.astimezone(timezone.utc).isoformat()
    return str(valor)


def build_receptor_catalog_status(
    receptor: dict[str, Any] | None,
    effective_config: dict[str, Any] | None,
    *,
    target: Any | None = None,
    molecules: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Estado del receptor en el catálogo para una corrida de cohorte.

    Usa `services/targets/seccion_catalogo.py::catalogo_de_la_corrida` sin
    inflar el sello: si la corrida difiere en hash, exhaustividad, poses,
    semilla o motor —o no los declara—, `aplica_a_esta_corrida` queda en False.
    """
    from services.targets.seccion_catalogo import catalogo_de_la_corrida

    rec = receptor if isinstance(receptor, dict) else {}
    cfg = effective_config if isinstance(effective_config, dict) else {}
    pdb_id = str(rec.get("pdb_id") or "").strip().upper() or None
    if target is None and pdb_id:
        target = SimpleNamespace(
            pdb_id=pdb_id,
            is_private=pdb_id.startswith("USR_"),
            is_community=False,
        )

    raw_sha = rec.get("prepared_sha256")
    if isinstance(raw_sha, str) and raw_sha.startswith("sha256:"):
        raw_sha = raw_sha[len("sha256:"):]
    elif not isinstance(raw_sha, str) or not raw_sha.strip():
        raw_sha = None

    cfg_seed = cfg.get("seed")
    effective_seed: Any = (
        cfg_seed if isinstance(cfg_seed, int) and not isinstance(cfg_seed, bool) and cfg_seed > 0 else None
    )
    if effective_seed is not None and molecules:
        row_eff_seeds = {m.get("effective_vina_seed") for m in molecules if "effective_vina_seed" in m}
        if None in row_eff_seeds:
            effective_seed = None
        elif row_eff_seeds and row_eff_seeds != {effective_seed}:
            effective_seed = tuple(sorted(str(s) for s in row_eff_seeds))

    docking_protocol = {
        "exhaustiveness": cfg.get("exhaustiveness"),
        "num_poses": cfg.get("num_poses"),
        "seed": effective_seed,
        "execution_provenance": {
            "receptor_sha256": raw_sha,
        },
    }
    catalogo = catalogo_de_la_corrida(target, docking_protocol)
    difiere = list(catalogo["difiere_en"])
    sin_declarar = list(catalogo["sin_declarar"])
    aplica = bool(catalogo["aplica_a_esta_corrida"])
    motor = cfg.get("docking_engine")
    if catalogo["seccion"] == "verificado" and motor is not None and str(motor).strip().lower() != "vina":
        if "motor" not in difiere:
            difiere.append("motor")
        aplica = False

    resultado = {
        "seccion": catalogo["seccion"],
        "pdb_id": catalogo["pdb_id"],
        "aplica_a_esta_corrida": aplica,
        "difiere_en": difiere,
        "sin_declarar": sin_declarar,
        "avisos": list(catalogo["avisos"]),
    }
    for clave in ("plataforma_medida", "plataforma_corrida", "medido_en_otra_plataforma"):
        if clave in catalogo:
            resultado[clave] = catalogo[clave]
    return resultado


def _load_verified_preparation_report(
    receptor: dict[str, Any] | None,
    resultados: dict[uuid.UUID, Any] | None = None,
) -> tuple[dict[str, Any] | None, str, str | None, str | None, list[str] | None]:
    """Localiza el informe de preparación SÓLO si su SHA-256 coincide con el congelado.

    Devuelve `(report, source_tag, reason, fallback_mode, fallback_chains)`.
    Nunca adjunta un informe cuyo `receptor_sha256` difiera del congelado.
    """
    import json

    rec = receptor if isinstance(receptor, dict) else {}
    frozen_sha = _normalize_sha256(rec.get("prepared_sha256"))
    fallback_mode: str | None = None
    fallback_chains: list[str] | None = None

    # 1) Informe incrustado en la procedencia congelada de la corrida (si existe).
    for clave in ("preparation_audit", "receptor_prep"):
        embedded = rec.get(clave)
        if isinstance(embedded, dict):
            emb_sha = _normalize_sha256(embedded.get("receptor_sha256"))
            if emb_sha and frozen_sha and emb_sha != frozen_sha:
                return (
                    None,
                    "hash_mismatch",
                    "El informe de preparación registrado corresponde a otro hash del receptor y no se adjunta.",
                    None,
                    None,
                )
            if any(
                embedded.get(k) is not None
                for k in (
                    "backbone_gaps",
                    "species_diff",
                    "prediccion",
                    "truncated_sidechains",
                    "protonation_method",
                    "protonacion_declarada",
                    "no_disponible",
                )
            ):
                return embedded, "frozen_receptor_provenance", None, None, None

    # 2) Informe completo o modo/cadenas congelados en los snapshots de la corrida.
    if resultados:
        for res in resultados.values():
            protocolo = getattr(res, "docking_protocol", None)
            if not isinstance(protocolo, dict):
                continue
            prov = protocolo.get("execution_provenance")
            if not isinstance(prov, dict):
                continue
            prov_sha = _normalize_sha256(prov.get("receptor_sha256"))
            if frozen_sha and prov_sha and prov_sha != frozen_sha:
                continue
            rprep = prov.get("receptor_prep")
            if not isinstance(rprep, dict):
                continue
            if fallback_mode is None and isinstance(rprep.get("modo_de_preparacion"), str):
                fallback_mode = rprep["modo_de_preparacion"]
            if fallback_chains is None and isinstance(rprep.get("prepared_chains"), list):
                fallback_chains = [str(c) for c in rprep["prepared_chains"]]
            if rprep.get("source") == "meeko_report" or (
                rprep.get("species_diff") is not None or rprep.get("backbone_gaps") is not None
            ):
                return rprep, "evaluation_snapshot", None, fallback_mode, fallback_chains

    # 3) Sidecar `.report.json` junto a `prepared_object`, verificado por hash exacto.
    prepared_object = rec.get("prepared_object")
    if frozen_sha and isinstance(prepared_object, str) and prepared_object.endswith(".pdbqt"):
        try:
            from utils.local_storage import path_for

            report_path = path_for(prepared_object[:-6] + ".report.json")
            if report_path.exists():
                datos = json.loads(report_path.read_text(encoding="utf-8"))
                if isinstance(datos, dict):
                    report_sha = _normalize_sha256(datos.get("receptor_sha256"))
                    if report_sha and report_sha == frozen_sha:
                        return datos, "meeko_report_sidecar", None, fallback_mode, fallback_chains
                    return (
                        None,
                        "hash_mismatch",
                        "El informe de preparación en disco corresponde a otro hash del receptor preparado y no se adjunta a esta corrida.",
                        fallback_mode,
                        fallback_chains,
                    )
        except (OSError, ValueError):
            pass

    return (
        None,
        "unavailable",
        "No consta un informe de preparación verificado para el SHA-256 congelado de este receptor.",
        fallback_mode,
        fallback_chains,
    )


def build_receptor_preparation_status(
    receptor: dict[str, Any] | None,
    *,
    resultados: dict[uuid.UUID, Any] | None = None,
) -> dict[str, Any]:
    """Estado verificado de preparación del receptor congelado de una cohorte.

    Exige coincidencia exacta de `prepared_sha256`: nunca adjunta una auditoría
    de otro hash ni reconstruye la preparación con la receta vigente.
    """
    report, source_tag, unavail_reason, fallback_mode, fallback_chains = (
        _load_verified_preparation_report(receptor, resultados)
    )
    if report is None:
        return {
            "status": "no_disponible",
            "source": source_tag,
            "receptor_sha256_verified": False,
            "reason": unavail_reason,
            "preparation_mode": fallback_mode,
            "prepared_chains": fallback_chains,
            "recipe_hash": None,
            "protonation_method": None,
            "flags": [],
            "details": {},
        }

    flags: list[dict[str, Any]] = []
    details: dict[str, Any] = {}
    has_measured_audit = False

    # ── Huecos del esqueleto ─────────────────────────────────────────
    huecos = report.get("backbone_gaps")
    if isinstance(huecos, list):
        has_measured_audit = True
        en_sitio = [h for h in huecos if isinstance(h, dict) and h.get("site_critical")]
        details["backbone_gaps_total"] = len(huecos)
        details["backbone_gaps_near_site"] = len(en_sitio)
        if en_sitio:
            flags.append({"code": "backbone_gaps_near_site", "severity": "blocked", "count": len(en_sitio)})
        elif huecos:
            flags.append({"code": "backbone_gaps_far", "severity": "review", "count": len(huecos)})

    # ── Cadenas laterales truncadas ──────────────────────────────────
    truncadas = report.get("truncated_sidechains")
    if isinstance(truncadas, list):
        has_measured_audit = True
        trunc_sitio = [t for t in truncadas if isinstance(t, dict) and t.get("site_critical")]
        details["truncated_sidechains_total"] = len(truncadas)
        details["truncated_sidechains_near_site"] = len(trunc_sitio)
        if trunc_sitio:
            flags.append({"code": "truncated_sidechains_near_site", "severity": "review", "count": len(trunc_sitio)})
        elif truncadas:
            flags.append({"code": "truncated_sidechains", "severity": "review", "count": len(truncadas)})

    # ── Metales, cofactores, aguas y cadenas excluidas (species_diff) ─
    diff = report.get("species_diff")
    near_site = diff.get("near_site") if isinstance(diff, dict) and diff.get("state") == "evaluado" else None
    if isinstance(near_site, dict):
        has_measured_audit = True
        retiradas = [f for f in (near_site.get("removed") or []) if isinstance(f, dict)]
        conservadas = [f for f in (near_site.get("preserved") or []) if isinstance(f, dict)]

        metales_ret = [f for f in retiradas if f.get("category") == "metal"]
        cofactores_ret = [f for f in retiradas if f.get("category") == "organic_cofactor"]
        cofactores_no_despl = [
            f
            for f in retiradas
            if f.get("category") == "site_ligand"
            and str(f.get("name") or "").upper() in _COFACTORES_NO_DESPLAZABLES
        ]
        metales_cons = [f for f in conservadas if f.get("category") == "metal"]
        aguas_ret = [f for f in retiradas if f.get("category") == "water"]
        aguas_cons = [f for f in conservadas if f.get("category") == "water"]
        cadenas_excl = (
            near_site.get("protein_residues_removed")
            if isinstance(near_site.get("protein_residues_removed"), dict)
            else {}
        )

        details["metals_removed_near_site"] = sorted({str(f.get("name")) for f in metales_ret if f.get("name")})
        details["cofactors_removed_near_site"] = sorted(
            {str(f.get("name")) for f in (*cofactores_ret, *cofactores_no_despl) if f.get("name")}
        )
        details["metals_preserved_near_site"] = sorted({str(f.get("name")) for f in metales_cons if f.get("name")})
        details["waters_removed_near_site"] = len(aguas_ret)
        details["waters_preserved_near_site"] = len(aguas_cons)
        details["excluded_chains_near_site"] = sorted(str(c) for c in cadenas_excl.keys())

        if metales_ret:
            flags.append({
                "code": "metals_removed_near_site",
                "severity": "blocked",
                "count": len(metales_ret),
                "items": details["metals_removed_near_site"],
            })
        if cofactores_ret or cofactores_no_despl:
            flags.append({
                "code": "cofactors_removed_near_site",
                "severity": "blocked",
                "count": len(cofactores_ret) + len(cofactores_no_despl),
                "items": details["cofactors_removed_near_site"],
            })
        if metales_cons:
            flags.append({
                "code": "metals_preserved_near_site",
                "severity": "review",
                "count": len(metales_cons),
                "items": details["metals_preserved_near_site"],
            })
        if aguas_ret:
            flags.append({
                "code": "waters_removed_near_site",
                "severity": "review",
                "count": len(aguas_ret),
            })
        if cadenas_excl:
            flags.append({
                "code": "excluded_chains_near_site",
                "severity": "review",
                "count": len(cadenas_excl),
                "items": details["excluded_chains_near_site"],
            })
    elif isinstance(report.get("no_disponible"), dict) and report["no_disponible"].get("species_diff"):
        has_measured_audit = True
        flags.append({"code": "species_diff_unavailable", "severity": "review"})

    # ── Estructura predicha: pLDDT y fuente declarada ────────────────
    pred = report.get("prediccion")
    if isinstance(pred, dict):
        has_measured_audit = True
        declaracion = pred.get("declaracion") if isinstance(pred.get("declaracion"), dict) else {}
        fuente_decl = declaracion.get("fuente") if declaracion.get("usada") else None
        herramienta_decl = declaracion.get("herramienta") if declaracion.get("usada") else None
        sitio_plddt = pred.get("sitio") if isinstance(pred.get("sitio"), dict) else None
        no_disp_pred = pred.get("no_disponible")
        details["prediction"] = {
            "is_predicted": bool(pred.get("es_predicha")),
            "source": pred.get("fuente"),
            "declared_source": fuente_decl,
            "declared_tool": herramienta_decl,
            "unavailable_code": no_disp_pred,
            "site_min_plddt": sitio_plddt.get("minimo") if sitio_plddt else None,
            "site_below_70": int(sitio_plddt.get("n_bajo_70") or 0) if sitio_plddt else None,
        }
        if no_disp_pred:
            flags.append({
                "code": "predicted_confidence_unavailable",
                "severity": "review",
                "detail_code": str(no_disp_pred),
                "declared_source": fuente_decl,
                "declared_tool": herramienta_decl,
            })
        elif pred.get("es_predicha"):
            if sitio_plddt is None or not sitio_plddt.get("con_plddt"):
                flags.append({
                    "code": "predicted_confidence_unavailable",
                    "severity": "review",
                    "declared_source": fuente_decl,
                    "declared_tool": herramienta_decl,
                })
            elif int(sitio_plddt.get("n_bajo_70") or 0) > 0:
                flags.append({
                    "code": "low_plddt_near_site",
                    "severity": "review",
                    "count": int(sitio_plddt["n_bajo_70"]),
                    "min_plddt": sitio_plddt.get("minimo"),
                })

    if any(f.get("severity") == "blocked" for f in flags):
        estado = "bloqueada"
    elif any(f.get("severity") == "review" for f in flags):
        estado = "requiere_revision"
    elif has_measured_audit:
        estado = "lista"
    else:
        estado = "no_disponible"

    prep_mode = report.get("modo_de_preparacion") or fallback_mode
    prepared_chains = (
        [str(c) for c in report["prepared_chains"]]
        if isinstance(report.get("prepared_chains"), list)
        else fallback_chains
    )
    protonation = (
        "Declarada por el usuario"
        if isinstance(report.get("protonacion_declarada"), dict)
        else report.get("protonation_method")
    )
    return {
        "status": estado,
        "source": source_tag,
        "receptor_sha256_verified": True,
        "reason": (
            None
            if estado != "no_disponible"
            else "El informe de preparación no contiene controles estructurales medidos."
        ),
        "preparation_mode": str(prep_mode) if prep_mode else None,
        "prepared_chains": prepared_chains,
        "recipe_hash": report.get("recipe_hash"),
        "protonation_method": protonation,
        "flags": flags,
        "details": details,
    }


async def build_run_evidence(
    db: AsyncSession, *, run: CohortRunORM, cohort: CohortORM, sort: str | None = None
) -> dict[str, Any]:
    """El resumen completo. Determinista salvo por lo que ya guardó la corrida."""
    filas, resultados = await collect_rows(db, run.id)
    evidencia = build_molecule_evidence(filas, resultados, effective_config=run.effective_config_json)
    if sort == SORT_BY_OBSERVED_AFFINITY:
        evidencia = sort_by_observed_affinity(evidencia)
    # SCI-A-004: los límites necesitan los veredictos de esta corrida, así que
    # la cobertura se calcula antes y se reutiliza en vez de llamarla inline.
    cobertura = build_coverage(run, filas, resultados)

    target = None
    receptor_prov = run.receptor_provenance_json or {}
    target_id_raw = receptor_prov.get("catalog_target_id")
    if target_id_raw:
        try:
            target = await db.get(TargetORM, uuid.UUID(str(target_id_raw)))
        except (ValueError, TypeError):
            target = None
    if target is None and receptor_prov.get("pdb_id"):
        pdb_id_str = str(receptor_prov["pdb_id"]).strip().upper()
        if pdb_id_str:
            target = (
                await db.execute(
                    select(TargetORM)
                    .where(TargetORM.pdb_id == pdb_id_str)
                    .order_by(TargetORM.is_private.asc())
                )
            ).scalars().first()
    receptor_catalog = build_receptor_catalog_status(
        receptor_prov,
        run.effective_config_json,
        target=target,
        molecules=evidencia,
    )
    receptor_preparation = build_receptor_preparation_status(
        receptor_prov,
        resultados=resultados,
    )
    docked_species_summary = build_docked_species_summary(evidencia)

    snapshot = cohort.preflight_snapshot_json or {}
    return {
        "contract": EVIDENCE_CONTRACT,
        "run_id": str(run.id),
        "cohort_id": str(cohort.id),
        "cohort_name": cohort.name,
        "run_status": run.status,
        "created_at": _iso(getattr(run, "created_at", None)),
        "started_at": _iso(getattr(run, "started_at", None)),
        "finished_at": _iso(getattr(run, "finished_at", None)),
        "sorted_by": sort or "source_row_index",
        "cohort_fingerprint": run.cohort_fingerprint,
        "run_fingerprint": run.run_fingerprint,
        "effective_config": run.effective_config_json,
        "receptor": run.receptor_provenance_json,
        "receptor_catalog": receptor_catalog,
        "receptor_preparation": receptor_preparation,
        "docked_species_summary": docked_species_summary,
        "coverage": cobertura,
        "molecules": evidencia,
        "labeled_metrics": build_labeled_metrics(evidencia, run_status=run.status),
        "provenance": {
            "cohort": cohort.provenance_json,
            "preflight_summary": snapshot.get("summary"),
            "execution_contract": ex.RUN_CONTRACT,
            "evidence_contract": EVIDENCE_CONTRACT,
            "stages": list(ex.COHORT_RUN_STAGES),
        },
        "limits": limites_de_la_evidencia(
            (cobertura.get("structural_funnel") or {}).get("physical_verdicts")
        ),
    }


#: Lo que el resumen de un lote NO permite concluir; va a la interfaz y al PDF.
#: Son los límites que valen SIEMPRE, independientes de lo que midió la corrida.
LIMITES_DE_LA_EVIDENCIA = (
    "Completar un acoplamiento no demuestra actividad ni afinidad experimental.",
    "La afinidad Vina observada es una señal de ranking dentro de este protocolo, "
    "no una medida de energía libre.",
    "No hay puntuación agregada ni ranking de candidatos: este resumen no ordena "
    "moléculas por mérito farmacológico.",
    "Las filas «Fallida» y «No evaluada» no son evidencia negativa sobre sus "
    "moléculas: describen lo que le pasó al motor.",
)


def limite_de_validez_fisica(veredictos: dict[str, int] | None) -> str:
    """El límite de validez física de ESTA cohorte, no el de cualquiera.

    SCI-A-004. Antes era una frase fija —«las poses de esta cohorte no han
    superado todavía una validación geométrica/física automática»— que el PDF
    imprimía siempre, incluso debajo de su propio recuento de «controles
    superados: 1». El documento se contradecía a sí mismo y firmaba la
    contradicción con su SHA-256.

    Las tres ramas corresponden a lo que el embudo registra: nadie recibió
    veredicto, todas las que lo recibieron pasaron, o hay fallos y revisiones
    que el lector tiene que ver. Lo que NO cambia es la reserva de fondo:
    superar la batería no es actividad ni afinidad experimental.
    """
    veredictos = veredictos or {}
    passed = int(veredictos.get("passed") or 0)
    failed = int(veredictos.get("failed") or 0)
    review = int(veredictos.get("review") or 0)
    con_veredicto = passed + failed + review

    if con_veredicto == 0:
        return (
            "Ninguna pose de esta cohorte recibió un veredicto geométrico/físico "
            "automático; una afinidad sólo es interpretable después de revisar la pose."
        )
    if failed == 0 and review == 0:
        return (
            "Las poses evaluadas de esta cohorte superaron los controles geométricos y "
            "químicos de esta batería; superarlos no demuestra actividad ni afinidad "
            "experimental."
        )
    return (
        "Parte de esta cohorte no superó los controles geométricos/físicos automáticos: "
        "el desglose por veredicto está arriba, y una afinidad sólo es interpretable "
        "después de revisar la pose."
    )


def limites_de_la_evidencia(veredictos: dict[str, int] | None) -> list[str]:
    """Los límites del lote, con el de validez física ajustado a la corrida."""
    primero, *resto = LIMITES_DE_LA_EVIDENCIA
    return [primero, limite_de_validez_fisica(veredictos), *resto]
