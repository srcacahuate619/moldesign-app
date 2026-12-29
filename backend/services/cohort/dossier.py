"""
Dossier de cohorte: la lectura humana y su contraparte verificable.

# Un solo protocolo de empaquetado

El ZIP se arma con `services/dossier/package.py::empaquetar`, el MISMO núcleo
que usa el dossier de caso desde Sprint 4. No hay un segundo protocolo de
checksums, y por eso `scripts/verify_dossier_package.py` —el mismo verificador—
valida los dos sin saber cuál está mirando.

Lo que cambia es QUÉ va dentro. Lo que no cambia es cómo se declara, se hashea
y se sella.

# Lo que el manifiesto promete

Todos los artefactos aparecen, incluidos los que NO están: un artefacto ausente
se declara con `NO_DISPONIBLE` y su razón. Omitirlo dejaría al lector sin saber
si el archivo no se generó o si alguien lo quitó del ZIP.

# Lo que el PDF NO dice

No hay ranking de candidatos, ni puntuación agregada, ni «mejores fármacos».
Hay cobertura, excepciones, afinidad Vina observada y, si son evaluables,
métricas etiquetadas con su límite de interpretación al lado.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, timezone
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import CondPageBreak, KeepTogether, SimpleDocTemplate, Spacer, TableStyle

from core.i18n import current_locale, translate_text
from services.dossier.package import (
    texto_donde_obtener_el_verificador,
    ArchivoPaquete,
    _json_canonico,
    empaquetar,
    sanitizar,
)
from services.cohort.schemas import modo_tautomero_de
from services.dossier.localization import traducir_dossier
from services.dossier.pdf import Paragraph, Table, _Chrome, _escapar, _estilos, _fuentes_de_texto, _romper_largo
from services.dossier.taxonomy import Estado

#: Contrato del dossier de cohorte.
COHORT_DOSSIER_CONTRACT = "cohort_dossier/v1"

#: Filas que se imprimen en la tabla del PDF. Un PDF de 500 filas no se lee; el
#: ZIP lleva `rows.csv` con TODAS, y el PDF lo dice explícitamente.
MAX_PDF_ROWS = 60

#: Altura mínima antes de abrir una tabla larga en la página actual: exige que
#: quepan al menos el título/encabezado y 5 renglones de datos; si cabe menos,
#: salta de página para evitar encabezados huérfanos o tablas cortadas al nacer.
_MIN_ALTURA_TABLA_SUBSECCION = 4.8 * cm
_MIN_ALTURA_TABLA_SECCION = 5.8 * cm
_MIN_ALTURA_TABLA_CONTROLES = 5.2 * cm


def raiz_paquete_cohorte(cohort_name: str, run_id: uuid.UUID) -> str:
    corta = sanitizar(str(run_id), maximo=12)
    return f"moldesign_cohort_{sanitizar(cohort_name, maximo=40)}_run_{corta}"


# ── PDF ──────────────────────────────────────────────────────────────


#: Los códigos que guarda la corrida (`cohort/execution.py`, `cohort/taxonomy.py`), con el nombre que se imprime. El PDF
#: imprimía «completed», «catalogo» y «none» tal cual (N2). Un valor que no esté aquí se imprime como llegó.
_ROTULOS = {
    "queued": "En cola", "running": "En curso", "completed": "Completada",
    "completed_with_exceptions": "Completada con excepciones", "failed": "Fallida",
    "interrupted": "Interrumpida", "cancelled": "Cancelada", "pending": "Pendiente",
    "not_evaluated": "No evaluada", "duplicate_reused": "Duplicada: se reutilizó el resultado",
    "catalogo": "Catálogo", "cohorte": "Declarada por la cohorte",
    "reference": "Referencia", "positive": "Positivo", "negative": "Negativo", "none": "Ninguno",
}

_ROTULOS_FISICOS = {
    "passed": "Superados",
    "failed": "Fallidos",
    "review": "Revisión",
    "not_evaluated": "No evaluada",
}

_CAMPOS_SELLO = {
    "receptor": "receptor",
    "exhaustiveness": "exhaustividad",
    "num_poses": "poses",
    "seed": "semilla",
    "motor": "motor",
}

_ESTADOS_PREPARACION_RECEPTOR = {
    "lista": "Lista",
    "requiere_revision": "Requiere revisión",
    "bloqueada": "Bloqueada",
    "no_disponible": "No disponible",
}

_MODOS_PREPARACION_CORTO = {
    "respetar": "modo: estructura preparada por el usuario",
    "pdbqt_con_origen": "modo: PDBQT con origen",
    "pdbqt_sin_origen": "modo: PDBQT sin origen",
}

_MOTIVOS_ESPECIE_PDF = {
    "bases_proximas": "Dos centros básicos próximos (≤ 3 enlaces; piperazina o diamina)",
    "sulfonil_piperazina": "N-sulfonil-piperazina (el sulfonilo reduce el pKa distal)",
    "acido_enolico": "Ácido enólico vinílogo (sin clase verificada en la tabla de pKa)",
    "amina_con_atractor": "Amina protonada con grupo atractor cercano",
    "alfa_aminoester": "Amina primaria protonada en α-aminoéster",
    "n_alquilmorfolina": "Nitrógeno protonado en N-alquilmorfolina",
    "revision_biguanida": "Biguanida en revisión por datos experimentales discrepantes",
    "clases_sin_pka": "Grupo químico sin pKa verificado en la tabla",
    "quimica_no_resuelta": "Población del microestado no resuelta por constante verificada",
    "protonacion_no_aplicada": "Protonación a pH no aplicada; se acopló la forma neutra",
}


def _rotulo(valor: Any) -> str:
    """El código de sistema con su nombre, en el idioma del documento."""
    texto = "—" if valor is None else str(valor)
    return translate_text(_ROTULOS.get(texto, texto))


def _rotulo_fisico(entrada: dict[str, Any]) -> str:
    ev = entrada.get("structural_evidence")
    stage = ev.get("stage_status") if isinstance(ev, dict) else None
    if not stage:
        return "—"
    return translate_text(_ROTULOS_FISICOS.get(str(stage), str(stage)))


def _formato_fecha_utc(valor: Any) -> str:
    if not valor:
        return "—"
    if isinstance(valor, datetime):
        dt = valor.replace(tzinfo=timezone.utc) if valor.tzinfo is None else valor.astimezone(timezone.utc)
        return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    texto = str(valor).strip()
    if not texto:
        return "—"
    try:
        dt = datetime.fromisoformat(texto.replace("Z", "+00:00"))
        dt = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
        return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except ValueError:
        return texto


def _formato_aciertos(valor: Any) -> str:
    if isinstance(valor, (int, float)) and not isinstance(valor, bool):
        numero = float(valor)
        if numero.is_integer():
            return str(int(numero))
        return f"{numero:.2f}".rstrip("0").rstrip(".")
    return str(valor)


def _limpiar_prosa_pdf(texto: str) -> str:
    """Reemplaza códigos de estado entre comillas inversas por rótulos legibles en el PDF.

    Conserva intacto el JSON de evidencia; sólo limpia la prosa impresa para no
    mezclar códigos internos (`failed`, `not_evaluated`) con texto dirigido a personas.
    """
    if "`" not in texto:
        return texto
    en = current_locale() == "en"
    reemplazos = {
        "`failed`": "“Failed”" if en else f"«{translate_text('Fallida')}»",
        "`not_evaluated`": "“Not evaluated”" if en else f"«{translate_text('No evaluada')}»",
    }
    limpio = texto
    for codigo, rotulo in reemplazos.items():
        limpio = limpio.replace(codigo, rotulo)
    return limpio


def _clave_semilla(row: dict[str, Any]) -> tuple[Any, Any, Any]:
    return (
        row.get("effective_vina_seed") or None,
        row.get("observed_vina_seed"),
        row.get("seed_origin"),
    )


def _estado_en_catalogo(evidencia: dict[str, Any]) -> str:
    catalogo = evidencia.get("receptor_catalog")
    if not isinstance(catalogo, dict):
        from services.cohort.evidence import build_receptor_catalog_status

        catalogo = build_receptor_catalog_status(
            evidencia.get("receptor"),
            evidencia.get("effective_config"),
            molecules=evidencia.get("molecules"),
        )
    if not catalogo.get("pdb_id"):
        return translate_text("NO DECLARADO")
    seccion = catalogo.get("seccion")
    if seccion is None:
        return translate_text("Receptor propio")
    if seccion == "demostracion":
        return translate_text("Demostración")
    from services.targets.seccion_catalogo import nombre_plataforma

    otra_plataforma = bool(catalogo.get("medido_en_otra_plataforma"))
    plat_med = nombre_plataforma(catalogo.get("plataforma_medida"))
    plat_cor = nombre_plataforma(catalogo.get("plataforma_corrida"))
    if catalogo.get("aplica_a_esta_corrida"):
        if otra_plataforma:
            return translate_text(
                f"Verificado (medido en {plat_med}; no reproducido en {plat_cor})"
            )
        return translate_text("Verificado")
    base = translate_text("Verificado · no describe esta corrida")
    partes: list[str] = []
    difiere = [translate_text(_CAMPOS_SELLO.get(c, str(c))) for c in (catalogo.get("difiere_en") or [])]
    sin_declarar = [translate_text(_CAMPOS_SELLO.get(c, str(c))) for c in (catalogo.get("sin_declarar") or [])]
    if difiere:
        partes.append(f"{translate_text('difiere en')}: {', '.join(difiere)}")
    if sin_declarar:
        partes.append(f"{translate_text('sin declarar')}: {', '.join(sin_declarar)}")
    if otra_plataforma:
        partes.append(translate_text(f"medido en {plat_med}, no reproducido en {plat_cor}"))
    if partes:
        return f"{base} ({'; '.join(partes)})"
    return base


def _estado_preparacion_receptor(evidencia: dict[str, Any]) -> str:
    """Resumen conciso y honesto del estado de preparación del receptor congelado."""
    prep = evidencia.get("receptor_preparation")
    if not isinstance(prep, dict):
        return (
            f"{translate_text('No disponible')} "
            f"({translate_text('sin informe de preparación para este hash')})"
        )
    estado_clave = str(prep.get("status") or "no_disponible")
    estado_txt = translate_text(_ESTADOS_PREPARACION_RECEPTOR.get(estado_clave, "No disponible"))

    if estado_clave == "no_disponible":
        if prep.get("source") == "hash_mismatch":
            detalle = translate_text("el informe en disco corresponde a otro hash")
        else:
            detalle = translate_text("sin informe de preparación para este hash")
        return f"{estado_txt} ({detalle})"

    partes: list[str] = []
    modo = prep.get("preparation_mode")
    if isinstance(modo, str) and modo in _MODOS_PREPARACION_CORTO:
        partes.append(translate_text(_MODOS_PREPARACION_CORTO[modo]))

    for flag in prep.get("flags") or []:
        if not isinstance(flag, dict):
            continue
        code = str(flag.get("code") or "")
        count = flag.get("count")
        items = [str(i) for i in (flag.get("items") or []) if i]
        if code == "backbone_gaps_near_site":
            partes.append(f"{count} {translate_text('hueco(s) junto al sitio')}")
        elif code == "backbone_gaps_far":
            partes.append(f"{count} {translate_text('hueco(s) lejos del sitio')}")
        elif code == "metals_removed_near_site":
            lbl = translate_text("metales retirados junto al sitio")
            partes.append(f"{lbl}: {', '.join(items)}" if items else f"{count} {lbl}")
        elif code == "cofactors_removed_near_site":
            lbl = translate_text("cofactores retirados junto al sitio")
            partes.append(f"{lbl}: {', '.join(items)}" if items else f"{count} {lbl}")
        elif code == "metals_preserved_near_site":
            lbl = translate_text("metales conservados junto al sitio")
            partes.append(f"{lbl}: {', '.join(items)}" if items else f"{count} {lbl}")
        elif code == "waters_removed_near_site":
            partes.append(f"{count} {translate_text('agua(s) retirada(s) junto al sitio')}")
        elif code == "excluded_chains_near_site":
            lbl = translate_text("cadenas excluidas junto al sitio")
            partes.append(f"{lbl}: {', '.join(items)}" if items else f"{count} {lbl}")
        elif code == "truncated_sidechains_near_site":
            partes.append(f"{count} {translate_text('cadena(s) lateral(es) truncada(s) junto al sitio')}")
        elif code == "truncated_sidechains":
            partes.append(f"{count} {translate_text('cadena(s) lateral(es) truncada(s)')}")
        elif code == "low_plddt_near_site":
            partes.append(f"{count} {translate_text('residuo(s) del sitio con pLDDT < 70')}")
        elif code == "predicted_confidence_unavailable":
            if flag.get("detail_code") == "fuente_sin_declarar":
                partes.append(translate_text("fuente de estructura sin declarar (pLDDT no leído)"))
            else:
                partes.append(translate_text("confianza pLDDT no disponible"))
        elif code == "species_diff_unavailable":
            partes.append(translate_text("sin auditoría de heteroátomos (falta estructura de origen)"))

    details = prep.get("details") if isinstance(prep.get("details"), dict) else {}
    pred = details.get("prediction") if isinstance(details.get("prediction"), dict) else {}
    fuente_decl = pred.get("declared_source")
    if fuente_decl == "boltz2":
        partes.append(translate_text("fuente declarada: Boltz-2"))
    elif fuente_decl == "experimental":
        partes.append(translate_text("fuente declarada: experimental"))
    elif fuente_decl and pred.get("declared_tool"):
        partes.append(f"{translate_text('fuente declarada')}: {pred['declared_tool']}")

    if partes:
        return f"{estado_txt} ({'; '.join(partes)})"
    return estado_txt


def _rotulos_motivos_especie(item: dict[str, Any]) -> str:
    motivos: list[str] = []
    vistos: set[str] = set()
    for r in item.get("review_reasons") or []:
        if not isinstance(r, dict):
            continue
        code = str(r.get("code") or "")
        if code in _MOTIVOS_ESPECIE_PDF:
            txt = translate_text(_MOTIVOS_ESPECIE_PDF[code])
        else:
            txt = translate_text(str(r.get("reason") or code or "—"))
        if txt and txt not in vistos:
            vistos.add(txt)
            motivos.append(txt)
    if not motivos:
        for code in item.get("codes") or []:
            code_str = str(code)
            txt = translate_text(_MOTIVOS_ESPECIE_PDF.get(code_str, code_str))
            if txt and txt not in vistos:
                vistos.add(txt)
                motivos.append(txt)
    return "; ".join(motivos) if motivos else "—"


def _resumen_especies_cohorte(evidencia: dict[str, Any]) -> dict[str, Any]:
    resumen = evidencia.get("docked_species_summary")
    if isinstance(resumen, dict):
        return resumen
    from services.cohort.evidence import build_docked_species_summary

    return build_docked_species_summary(evidencia.get("molecules") or [])


def _tabla(datos: list[list[Any]], est, anchos: list[float]) -> Table:
    regular, negrita_font = _fuentes_de_texto()
    est_th = ParagraphStyle(
        "CohorteTH", parent=est["celda"], fontName=negrita_font, fontSize=7, leading=8.8,
        textColor=colors.white,
    )
    est_td = ParagraphStyle(
        "CohorteTD", parent=est["celda"], fontName=regular, fontSize=7, leading=8.8,
        textColor=colors.HexColor("#0f172a"),
    )
    filas: list[list[Any]] = []
    for idx_fila, fila_cruda in enumerate(datos):
        fila: list[Any] = []
        for idx_col, celda in enumerate(fila_cruda):
            if isinstance(celda, str):
                texto = celda
                if idx_fila == 0:
                    texto = translate_text(texto)
                    fila.append(Paragraph(_escapar(texto), est_th))
                else:
                    if idx_col == 0:
                        sangria = "\u00a0\u00a0" if texto.startswith("  ") else ""
                        texto = sangria + translate_text(texto.lstrip() if sangria else texto)
                    fila.append(Paragraph(_escapar(texto), est_td))
            else:
                fila.append(celda)
        filas.append(fila)
    tabla = Table(filas, colWidths=anchos, repeatRows=1, hAlign="LEFT", splitInRow=1)
    tabla.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1a1a2e")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTSIZE", (0, 0), (-1, -1), 7),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9ced6")),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    return tabla


def _tautomero_label(config: dict[str, Any]) -> str:
    if modo_tautomero_de(config) == "entrada":
        return translate_text("El escrito en el archivo")
    return translate_text("Canónico de RDKit")


def _seed_origin_label(row: dict[str, Any]) -> str:
    labels = {"default": "predeterminada", "explicit": "elegida por el usuario", "recorded": "registrada"}
    return translate_text(labels.get(row.get("seed_origin"), "NO DECLARADA"))


def _observed_seed_label(row: dict[str, Any]) -> str:
    label = translate_text("Semilla observada")
    seed = row.get("observed_vina_seed")
    return f"{label}: {seed if seed is not None else translate_text('NO DECLARADA')}"


def render_cohort_dossier_pdf(evidencia: dict[str, Any]) -> io.BytesIO:
    """
    Dossier de cohorte en PDF. Determinista salvo por lo que ya trae la corrida.

    El orden de las secciones es el orden en que hay que leerlas: primero qué se
    preguntó y sobre qué, después qué entró y qué quedó fuera, y sólo al final
    los números — nunca al revés, porque una tabla de afinidades al principio se
    lee como un ranking de candidatos.
    """
    evidencia = traducir_dossier(evidencia, current_locale())
    est = _estilos()
    est["seccion"].keepWithNext = True
    est_sub = ParagraphStyle("CohorteSub", parent=est["cuerpo"], keepWithNext=True)
    est_cuerpo_keep = ParagraphStyle("CohorteCuerpoKeep", parent=est["cuerpo"], keepWithNext=True)
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=1.8 * cm,
        rightMargin=1.8 * cm,
        topMargin=2.0 * cm,
        bottomMargin=2.0 * cm,
        title=f"{translate_text('Dossier de cohorte')} · {evidencia['cohort_name']}",
        author="MolDesign",
        subject=translate_text("Evidencia computacional de una cohorte"),
    )

    cobertura = evidencia["coverage"]
    config = evidencia["effective_config"]
    receptor = evidencia["receptor"]
    metricas = evidencia["labeled_metrics"]
    moleculas = evidencia["molecules"]
    historia: list[Any] = []

    def parrafo(texto: str, estilo: str = "cuerpo") -> Paragraph:
        return Paragraph(_escapar(_limpiar_prosa_pdf(translate_text(texto))), est[estilo])

    def negrita(texto: str) -> Paragraph:
        # El énfasis es marcado de reportlab: el texto se traduce y se escapa, la etiqueta no. Con `parrafo("<b>…</b>")`
        # el PDF imprimía las etiquetas tal cual, en los dos idiomas.
        return Paragraph(f"<b>{_escapar(translate_text(texto))}</b>", est_sub)

    def vineta(texto: str) -> Paragraph:
        # El texto se traduce SIN la viñeta: con «· » delante ninguna frase del catálogo casaba y salía en castellano.
        return Paragraph("· " + _escapar(_limpiar_prosa_pdf(translate_text(texto))), est["cuerpo"])

    def titulo_seccion(titulo: str) -> Paragraph:
        return Paragraph(_escapar(translate_text(titulo)), est["seccion"])

    # ── 1. Identidad y pregunta computacional ────────────────────────
    fecha_ejecucion = _formato_fecha_utc(
        evidencia.get("finished_at") or evidencia.get("started_at") or evidencia.get("created_at")
    )
    historia.append(Paragraph(_escapar(f"{translate_text('Dossier de cohorte')} · {evidencia['cohort_name']}"), est["titulo"]))
    historia.append(parrafo(
        "Este documento responde una pregunta computacional y sólo una: qué entró en "
        "esta cohorte, qué se pudo acoplar bajo una configuración común, y qué quedó "
        "sin evaluar. NO responde si alguna de estas moléculas es un fármaco."
    ))
    historia.append(Spacer(1, 0.25 * cm))
    historia.append(_tabla(
        [
            ["Campo", "Valor"],
            ["Cohorte", evidencia["cohort_name"]],
            ["ID de corrida", str(evidencia.get("run_id") or "—")],
            ["Estado de la corrida", _rotulo(evidencia["run_status"])],
            ["Fecha de ejecución", fecha_ejecucion],
            ["Huella de cohorte", _romper_largo(evidencia["cohort_fingerprint"])],
            ["Huella de corrida", _romper_largo(evidencia["run_fingerprint"])],
            ["Contrato", COHORT_DOSSIER_CONTRACT],
        ],
        est, [4.2 * cm, 12.3 * cm],
    ))

    # ── 2. Cohorte y receptor ────────────────────────────────────────
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether([
        titulo_seccion("2 · Receptor"),
        _tabla(
            [
                ["Campo", "Valor"],
                ["PDB ID", receptor.get("pdb_id") or translate_text("NO DECLARADO")],
                ["Cadena", receptor.get("chain") or translate_text("NO DECLARADA")],
                ["Estado en catálogo", _estado_en_catalogo(evidencia)],
                ["Preparación del receptor", _estado_preparacion_receptor(evidencia)],
                ["SHA-256 del preparado", _romper_largo(str(receptor.get("prepared_sha256", translate_text("NO DISPONIBLE"))))],
                ["Tamaño (bytes)", str(receptor.get("prepared_size_bytes", "—"))],
                ["Objeto", receptor.get("prepared_object", "—")],
            ],
            est, [4.2 * cm, 12.3 * cm],
        ),
        parrafo(
            "El receptor preparado se congeló por su contenido. Dos corridas con el mismo "
            "SHA-256 usaron el mismo receptor; con hashes distintos, no, por mucho que la "
            "ruta coincida."
        ),
    ]))

    # ── 3. Configuración efectiva ────────────────────────────────────
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether([
        titulo_seccion("3 · Configuración efectiva"),
        parrafo("La misma para todas las filas. Se resolvió una vez, al abrir la corrida."),
        Spacer(1, 0.15 * cm),
        _tabla(
            [
                ["Parámetro", "Valor"],
                ["Caja (centro)", str(config.get("grid_center"))],
                ["Caja (tamaño)", str(config.get("grid_size"))],
                ["Origen de la caja", _rotulo(config.get("grid_origin"))],
                ["Motor", str(config.get("docking_engine"))],
                ["Versión del motor", str(config.get("engine_version") or translate_text("NO DISPONIBLE"))],
                ["Exhaustividad", str(config.get("exhaustiveness"))],
                ["Poses", str(config.get("num_poses"))],
                ["Semilla", str(config.get("seed")) if config.get("seed") else translate_text("semilla no reconstruible")],
                ["Tautómero del ligando", _tautomero_label(config)],
            ],
            est, [4.2 * cm, 12.3 * cm],
        ),
    ]))

    semillas_distintas = {_clave_semilla(r) for r in moleculas}
    if not moleculas:
        historia.append(Spacer(1, 0.2 * cm))
        historia.append(KeepTogether([
            negrita("Semilla efectiva por fila"),
            parrafo("Sin filas de trabajo registradas."),
        ]))
    elif len(semillas_distintas) == 1:
        ejemplo = moleculas[0]
        n_filas = len(moleculas)
        eff_txt = (
            str(ejemplo["effective_vina_seed"])
            if ejemplo.get("effective_vina_seed")
            else translate_text("semilla no reconstruible")
        )
        obs_txt = (
            str(ejemplo["observed_vina_seed"])
            if ejemplo.get("observed_vina_seed") is not None
            else translate_text("NO DECLARADA")
        )
        origen_txt = _seed_origin_label(ejemplo)
        resumen_semilla = (
            f"{translate_text('Todas las filas')} ({n_filas}/{n_filas}): "
            f"{translate_text('semilla efectiva')}: {eff_txt} · "
            f"{translate_text('semilla observada')}: {obs_txt} · "
            f"{translate_text('origen')}: {origen_txt}. "
            f"{translate_text('El detalle fila a fila consta en `rows.csv`.')}"
        )
        historia.append(Spacer(1, 0.2 * cm))
        historia.append(KeepTogether([
            negrita("Semilla efectiva por fila"),
            Paragraph(_escapar(resumen_semilla), est["cuerpo"]),
            parrafo("La semilla identifica el protocolo; no garantiza reproducción bit a bit."),
        ]))
    else:
        filas_semilla = sorted(moleculas, key=lambda r: r["source_row_index"])[:MAX_PDF_ROWS]
        seed_header = ["Fila", "Semilla efectiva", "Semilla observada", "Origen de la semilla"]
        tabla_semillas = _tabla(
            [seed_header] + [
                [
                    str(r["source_row_index"] + 1),
                    str(r["effective_vina_seed"]) if r.get("effective_vina_seed") else translate_text("semilla no reconstruible"),
                    str(r["observed_vina_seed"]) if r.get("observed_vina_seed") is not None else translate_text("NO DECLARADA"),
                    _seed_origin_label(r),
                ]
                for r in filas_semilla
            ],
            est, [1.2 * cm, 6.0 * cm, 4.0 * cm, 5.3 * cm],
        )
        historia.append(Spacer(1, 0.2 * cm))
        historia.append(CondPageBreak(_MIN_ALTURA_TABLA_SUBSECCION))
        historia.append(negrita("Semilla efectiva por fila"))
        historia.append(tabla_semillas)
        historia.append(parrafo("La semilla identifica el protocolo; no garantiza reproducción bit a bit. Todas las filas constan en rows.csv."))

    # ── 4. Cobertura y excepciones ───────────────────────────────────
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether([
        titulo_seccion("4 · Cobertura y excepciones"),
        _tabla(
            [
                ["Recuento", "Valor"],
                ["Filas en el archivo", str(cobertura["source_rows"])],
                ["Filas elegibles", str(cobertura["eligible_rows"])],
                ["Filas NO elegibles", str(cobertura["not_eligible_rows"])],
                ["Moléculas únicas acopladas", str(cobertura["unique_molecules_executed"])],
                ["Completadas", str(cobertura["completed_rows"])],
                ["Duplicados reutilizados", str(cobertura["duplicate_reused_rows"])],
                ["Fallidas", str(cobertura["failed_rows"])],
                ["No evaluadas", str(cobertura["not_evaluated_rows"])],
                ["Interrumpidas", str(cobertura["interrupted_rows"])],
                ["Canceladas", str(cobertura["cancelled_rows"])],
            ],
            est, [7.0 * cm, 9.5 * cm],
        ),
        parrafo(
            "Las filas NO elegibles nunca entraron: el preflight las declaró inválidas antes "
            "de ejecutar. No desaparecen del recuento porque el denominador tiene que seguir "
            "siendo el del archivo que se subió."
        ),
        parrafo(
            "«Fallida» y «no evaluada» describen lo que le pasó al MOTOR, no a la molécula. "
            "Ninguna de las dos es evidencia negativa."
        ),
    ]))

    # ── Embudo estructural: cada escalón con SU denominador ──────────
    embudo = cobertura.get("structural_funnel")
    if embudo:
        veredictos = embudo["physical_verdicts"]
        selector = embudo["selector_states"]
        total = embudo["input_rows"]

        def _sobre_total(valor: int) -> str:
            """Cada escalón contra el archivo COMPLETO, no contra el anterior."""
            if not total:
                return str(valor)
            conector = "of" if current_locale() == "en" else "de"
            return f"{valor} {conector} {total}"

        historia.append(Spacer(1, 0.3 * cm))
        historia.append(KeepTogether([
            negrita("Embudo estructural"),
            _tabla(
                [
                    ["Escalón", "Recuento (sobre el archivo)"],
                    ["Entradas totales", str(total)],
                    ["Válidas (elegibles)", _sobre_total(embudo["eligible_rows"])],
                    ["Ejecutadas", _sobre_total(embudo["executed_rows"])],
                    ["Con poses", _sobre_total(embudo["rows_with_poses"])],
                    ["Seleccionables (≥2 poses)", _sobre_total(embudo["selectable_rows"])],
                    ["Físicamente evaluadas", _sobre_total(embudo["physically_evaluated_rows"])],
                    ["  · controles superados", str(veredictos["passed"])],
                    ["  · controles fallidos", str(veredictos["failed"])],
                    ["  · requieren revisión", str(veredictos["review"])],
                    ["  · no evaluadas", str(veredictos["not_evaluated"])],
                    ["Selector: recomendó", str(selector["selected"])],
                    ["Selector: se abstuvo", str(selector["abstained"])],
                    ["Selector: no disponible", str(selector["unavailable"])],
                    ["Selector: falló", str(selector["error"])],
                ],
                est, [7.0 * cm, 9.5 * cm],
            ),
            parrafo(embudo["note"]),
            # SCI-A-007: `review` significa que la batería no cubrió todas las poses
            # O que la principal pasa y una alternativa falla. Decir sólo lo primero
            # negaba un fallo que el propio desglose de arriba ya cuenta.
            parrafo(
                "«Requiere revisión» significa que la batería no corrió entera, o que la pose "
                "principal pasa y alguna alternativa falla: NO es una pose aprobada. Sólo "
                "«controles superados» autoriza llamar válida a una pose."
            ),
        ]))

    # ── Exclusiones: ninguna fila desaparece del recuento ────────────
    exclusiones = cobertura.get("exclusions")
    if exclusiones and exclusiones.get("by_cause"):
        filas_ex = [["Causa", "Filas"]]
        for causa, cuenta in exclusiones["by_cause"].items():
            filas_ex.append([str(causa), str(cuenta)])
        filas_ex.append(["TOTAL EXCLUIDAS", str(exclusiones["total"])])
        bloque_ex = [
            negrita("Exclusiones y sus causas"),
            _tabla(filas_ex, est, [11.0 * cm, 5.5 * cm]),
            parrafo(
                "Se declaran una a una. Una molécula que no llegó al final no desaparece del "
                "informe: un recuento que sólo hablara de lo que salió bien no sería una cobertura."
            ),
        ]
        historia.append(Spacer(1, 0.3 * cm))
        if len(exclusiones["by_cause"]) <= 12:
            historia.append(KeepTogether(bloque_ex))
        else:
            historia.append(CondPageBreak(_MIN_ALTURA_TABLA_SUBSECCION))
            historia.extend(bloque_ex)

    # ── 5. Tabla de evidencia ────────────────────────────────────────
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(CondPageBreak(_MIN_ALTURA_TABLA_SECCION))
    historia.append(titulo_seccion("5 · Evidencia por molécula"))
    intro_mol = translate_text(
        f"{len(moleculas)} fila(s) de trabajo. La columna es la afinidad Vina observada: "
        "una señal de ranking dentro de este protocolo, no una medida de energía libre "
        "ni una probabilidad de actividad."
    )
    if evidencia.get("sorted_by") == "afinidad_vina_observada":
        intro_mol = (
            f"{intro_mol} "
            f"{translate_text('Ordenada por afinidad Vina observada (de más negativa a menos negativa).')}"
        )
    historia.append(Paragraph(_escapar(_limpiar_prosa_pdf(intro_mol)), est_cuerpo_keep))
    if len(moleculas) > MAX_PDF_ROWS:
        historia.append(Paragraph(
            _escapar(translate_text(
                f"Se imprimen las primeras {MAX_PDF_ROWS}. El paquete ZIP lleva `rows.csv` "
                "con todas."
            )),
            est_cuerpo_keep,
        ))
    historia.append(Spacer(1, 0.15 * cm))
    filas_pdf = [["#", "Nombre", "Estado", "Afinidad Vina obs. (kcal/mol)", "Etiq.", "Control", "Física"]]
    for entrada in moleculas[:MAX_PDF_ROWS]:
        afinidad = entrada["observed_vina_affinity_kcal_mol"]
        filas_pdf.append([
            str(entrada["source_row_index"] + 1),
            entrada["source_name"] or "—",
            _rotulo(entrada["status"]),
            f"{afinidad:.2f}" if afinidad is not None else translate_text("NO DISPONIBLE"),
            {True: translate_text("activa"), False: translate_text("inactiva"), None: "—"}[entrada["active_label"]],
            _rotulo(entrada["control_role"]),
            _rotulo_fisico(entrada),
        ])
    historia.append(_tabla(
        filas_pdf, est,
        [1.1 * cm, 4.4 * cm, 2.5 * cm, 3.0 * cm, 1.5 * cm, 1.8 * cm, 2.2 * cm],
    ))

    # ── Especie acoplada del ligando (resumen y alertas de revisión) ─
    resumen_esp = _resumen_especies_cohorte(evidencia)
    eval_esp = int(resumen_esp.get("evaluated_rows") or 0)
    rev_esp = int(resumen_esp.get("review_rows") or 0)
    unavail_esp = int(resumen_esp.get("unavailable_rows") or 0)
    total_esp = int(resumen_esp.get("total_rows") or len(moleculas))
    filas_esp_rev = list(resumen_esp.get("rows_in_review") or [])

    historia.append(Spacer(1, 0.25 * cm))
    if eval_esp == 0:
        historia.append(KeepTogether([
            negrita("Especie acoplada del ligando"),
            parrafo("NO DISPONIBLE: esta corrida no registró la especie acoplada por fila."),
        ]))
    else:
        extra_sin_datos = (
            f"; {unavail_esp} {translate_text('sin datos de especie')}"
            if unavail_esp
            else ""
        )
        linea_esp = (
            f"{rev_esp}/{eval_esp} {translate_text('con especie en revisión')} "
            f"({eval_esp}/{total_esp} {translate_text('filas con especie registrada')}{extra_sin_datos})."
        )
        if not filas_esp_rev:
            historia.append(KeepTogether([
                negrita("Especie acoplada del ligando"),
                Paragraph(_escapar(linea_esp), est["cuerpo"]),
            ]))
        else:
            filas_esp_visibles = sorted(filas_esp_rev, key=lambda r: int(r["source_row_index"]))[:MAX_PDF_ROWS]
            cabecera_esp = ["#", "Nombre", "pH", "Carga", "Motivo de revisión"]
            tabla_esp = _tabla(
                [cabecera_esp]
                + [
                    [
                        str(int(item["source_row_index"]) + 1),
                        item.get("source_name") or "—",
                        f"{float(item['ph']):g}" if item.get("ph") is not None else "—",
                        (
                            f"{int(item['charge']):+d}"
                            if item.get("charge") is not None and int(item["charge"]) != 0
                            else ("0" if item.get("charge") == 0 else "—")
                        ),
                        _rotulos_motivos_especie(item),
                    ]
                    for item in filas_esp_visibles
                ],
                est,
                [1.0 * cm, 3.6 * cm, 1.3 * cm, 1.4 * cm, 9.2 * cm],
            )
            bloque_esp: list[Any] = [
                negrita("Especie acoplada del ligando"),
                Paragraph(_escapar(linea_esp), est_cuerpo_keep),
                Spacer(1, 0.1 * cm),
                tabla_esp,
            ]
            if len(filas_esp_rev) > MAX_PDF_ROWS:
                nota_trunc = (
                    f"{translate_text('Se muestran las primeras')} {MAX_PDF_ROWS} "
                    f"{translate_text('filas en revisión.')} "
                    f"{translate_text('El detalle completo consta en evidence.json y rows.csv.')}"
                )
                bloque_esp.append(Paragraph(_escapar(nota_trunc), est["cuerpo"]))
            if len(filas_esp_visibles) <= 12:
                historia.append(KeepTogether(bloque_esp))
            else:
                historia.append(CondPageBreak(_MIN_ALTURA_TABLA_SUBSECCION))
                historia.extend(bloque_esp)

    # ── 6. Controles ─────────────────────────────────────────────────
    controles = metricas.get("controls") or []
    bloque_controles: list[Any] = [titulo_seccion("6 · Controles declarados")]
    if controles:
        filas_c = [["#", "Nombre", "Papel", "Etiqueta", "Afinidad Vina obs."]]
        for c in controles:
            afinidad = c["observed_vina_affinity_kcal_mol"]
            filas_c.append([
                str(c["source_row_index"] + 1),
                c["source_name"] or "—",
                _rotulo(c["control_role"]),
                {True: translate_text("activa"), False: translate_text("inactiva"), None: "—"}[c["active_label"]],
                f"{afinidad:.2f}" if afinidad is not None else translate_text("NO DISPONIBLE"),
            ])
        bloque_controles.append(_tabla(filas_c, est, [1.2 * cm, 5.5 * cm, 3.0 * cm, 2.5 * cm, 4.3 * cm]))
        bloque_controles.append(parrafo(
            "Los controles se reportan aparte y NO entran en la población de las métricas: "
            "un control positivo dentro de la población sube el enriquecimiento sin decir "
            "nada sobre la cohorte."
        ))
    else:
        bloque_controles.append(parrafo(
            "NINGÚN control declarado. No se ha inferido ninguno a partir de nombres, "
            "etiquetas ni posiciones. Sin control, el resultado de esta cohorte no tiene "
            "contra qué contrastarse."
        ))
    historia.append(Spacer(1, 0.35 * cm))
    if len(controles) <= 15:
        historia.append(KeepTogether(bloque_controles))
    else:
        historia.append(CondPageBreak(_MIN_ALTURA_TABLA_CONTROLES))
        historia.extend(bloque_controles)

    # ── 7. Métricas ──────────────────────────────────────────────────
    bloque_metricas: list[Any] = [titulo_seccion("7 · Métricas etiquetadas")]
    if metricas["status"] == "evaluated":
        filas_m = [["Métrica", "Valor", "n"]]
        filas_m.append(["ROC-AUC", f"{metricas['roc_auc']:.4f}", str(metricas["n_total"])])
        for ef in metricas["enrichment_factors"]:
            valor = ef["value"]
            filas_m.append([
                f"EF@{int(ef['fraction'] * 100)}%",
                f"{valor:.3f}" if valor is not None else translate_text("NO DISPONIBLE"),
                f"{_formato_aciertos(ef['n_actives_selected'])}/{ef['n_selected']}",
            ])
        bloque_metricas.append(_tabla(filas_m, est, [5.0 * cm, 6.0 * cm, 5.5 * cm]))
        bloque_metricas.append(parrafo(
            f"Población: {metricas['n_total']} moléculas canónicas etiquetadas "
            f"({metricas['n_positive']} activas, {metricas['n_negative']} inactivas), "
            f"cobertura {metricas['coverage']}."
        ))
        bloque_metricas.append(parrafo(metricas["interpretation_limit"]))
    else:
        bloque_metricas.append(parrafo(
            f"NO EVALUADAS · {metricas['reason_code']}: {metricas['reason']}"
        ))
        bloque_metricas.append(parrafo(
            "Una métrica calculada sin cumplir sus condiciones no es una métrica "
            "aproximada: es un número que parece un resultado."
        ))
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether(bloque_metricas))

    # ── 8. Incertidumbres y límites ──────────────────────────────────
    bloque_limites: list[Any] = [
        titulo_seccion("8 · Qué puede y qué NO puede concluirse"),
        parrafo("PUEDE concluirse:"),
        *[
            vineta(texto)
            for texto in [
                "Que estas moléculas se acoplaron contra este receptor con esta configuración.",
                "Qué proporción de la cohorte llegó a producir un resultado, y qué quedó fuera.",
                "Que dos corridas con la misma huella describen el mismo cálculo.",
            ]
        ],
        Spacer(1, 0.2 * cm),
        parrafo("NO puede concluirse:"),
        *[vineta(texto) for texto in evidencia["limits"]],
    ]
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether(bloque_limites))

    # ── 9. Próximos pasos ────────────────────────────────────────────
    bloque_pasos: list[Any] = [
        titulo_seccion("9 · Próximos pasos justificables"),
        *[
            vineta(texto)
            for texto in [
                "Revisar geométricamente las poses de las moléculas con mejor afinidad observada "
                "antes de atribuirles cualquier significado.",
                "Ejecutar un control de re-acoplamiento del ligando cristalográfico si el receptor "
                "lo tiene, para saber si el protocolo recupera una pose conocida.",
                "Repetir la cohorte con otra semilla y comparar el orden: si cambia, el orden no "
                "era estable.",
                "Ampliar los controles declarados. Una cohorte sin referencia no se puede "
                "interpretar aunque sus números sean buenos.",
            ]
        ],
        parrafo(
            "Ninguno de estos pasos recomienda un fármaco, un candidato clínico ni un "
            "compuesto seguro. Describen qué trabajo computacional queda justificado."
        ),
    ]
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether(bloque_pasos))

    # ── 10. Procedencia ──────────────────────────────────────────────
    procedencia = evidencia["provenance"]
    cohorte_prov = procedencia.get("cohort") or {}
    historia.append(Spacer(1, 0.35 * cm))
    historia.append(KeepTogether([
        titulo_seccion("10 · Procedencia"),
        _tabla(
            [
                ["Campo", "Valor"],
                ["Contrato de preflight", str(cohorte_prov.get("preflight_contract_version", "—"))],
                ["Contrato de fingerprint", str(cohorte_prov.get("fingerprint_contract", "—"))],
                ["Contrato de ejecución", str(procedencia.get("execution_contract", "—"))],
                ["Contrato de evidencia", str(procedencia.get("evidence_contract", "—"))],
                ["Versión de MolDesign", str(cohorte_prov.get("moldesign_version") or translate_text("NO DISPONIBLE"))],
                ["Versión de RDKit", str(cohorte_prov.get("rdkit_version") or translate_text("NO DISPONIBLE"))],
                ["Etapas ejecutadas", ", ".join(procedencia.get("stages") or [])],
            ],
            est, [5.5 * cm, 11.0 * cm],
        ),
    ]))

    doc.build(historia, canvasmaker=_Chrome)
    buffer.seek(0)
    return buffer


# ── ZIP ──────────────────────────────────────────────────────────────


def _species_review_csv(entrada: dict[str, Any]) -> str:
    ds = entrada.get("docked_species")
    if not isinstance(ds, dict) or ds.get("status") not in ("recorded", "review"):
        return "not_available"
    if ds["status"] == "review":
        codes = [
            str(r.get("code"))
            for r in (ds.get("review_reasons") or [])
            if isinstance(r, dict) and r.get("code")
        ]
        return f"review:{','.join(codes)}" if codes else "review"
    return "recorded"


def _rows_csv(moleculas: list[dict[str, Any]]) -> bytes:
    salida = io.StringIO(newline="")
    campos = [
        "source_row_index", "source_name", "canonical_smiles", "status",
        "observed_vina_affinity_kcal_mol", "molecule_id", "result_id", "task_id",
        "active_label", "control_role", "duplicate_of_row", "reused_from_row",
        "error_code", "effective_vina_seed", "observed_vina_seed", "seed_origin", "seed_status",
        "docked_smiles", "species_review",
    ]
    escritor = csv.DictWriter(salida, fieldnames=campos, extrasaction="ignore", lineterminator="\n")
    escritor.writeheader()
    for entrada in moleculas:
        ds = entrada.get("docked_species")
        fila_csv = {campo: entrada.get(campo) for campo in campos}
        fila_csv["docked_smiles"] = ds.get("docked_smiles") if isinstance(ds, dict) else None
        fila_csv["species_review"] = _species_review_csv(entrada)
        escritor.writerow(fila_csv)
    return salida.getvalue().encode("utf-8")


def _readme_cohorte(evidencia: dict[str, Any], raiz: str) -> bytes:
    cobertura = evidencia["coverage"]
    metricas = evidencia["labeled_metrics"]
    estado_metricas = (
        translate_text("evaluadas")
        if metricas["status"] == "evaluated"
        else f"{translate_text('NO EVALUADAS')} ({metricas['reason_code']})"
    )
    contraparte = translate_text(
        "La contraparte verificable de `dossier.pdf`. Permite comprobar que la lectura\n"
        "del PDF se hizo sobre estos archivos y no sobre otros."
    )
    mismo_verificador = translate_text(
        "Es el MISMO verificador que valida los paquetes de caso: un solo protocolo de\n"
        "manifiesto y checksums para todo el producto."
    )
    mismo_verificador = mismo_verificador + "\n\n" + texto_donde_obtener_el_verificador()
    resultado_invalido = translate_text(
        "Si el resultado no es `VÁLIDO`, no uses el contenido: el paquete no describe lo\n"
        "que dice describir."
    )
    ciclo_zip = translate_text("el ZIP no se contiene a sí mismo;")
    ciclo_checksums = translate_text("`checksums.sha256` no se hashea a sí mismo;")
    ciclo_manifest = translate_text(
        "`manifest.json` no se declara a sí mismo dentro de `files` — su integridad la\n"
        "  cubre `checksums.sha256`, que se calcula después."
    )
    artefactos_ausentes = translate_text(
        f"Los artefactos que NO estaban disponibles aparecen en el manifiesto con estado\n"
        f"`{Estado.NO_DISPONIBLE.value}` y su razón. No se omiten y no se fabrican."
    )
    validez_no_garantizada = translate_text(
        "No garantiza validez científica. Completar un acoplamiento no demuestra\n"
        "  actividad."
    )
    sin_ranking = translate_text("No contiene ranking de candidatos ni puntuación agregada.")
    sin_reproducibilidad = translate_text(
        "No garantiza reproducibilidad bit a bit: eso depende de la versión del motor y\n"
        "  del hardware."
    )
    moleculas = evidencia.get("molecules") or []
    semillas_distintas = {_clave_semilla(r) for r in moleculas}
    if not moleculas:
        semillas = f"- {translate_text('Sin filas de trabajo registradas.')}"
    elif len(semillas_distintas) == 1:
        ejemplo = moleculas[0]
        n_filas = len(moleculas)
        eff_txt = (
            str(ejemplo["effective_vina_seed"])
            if ejemplo.get("effective_vina_seed")
            else translate_text("semilla no reconstruible")
        )
        obs_txt = (
            str(ejemplo["observed_vina_seed"])
            if ejemplo.get("observed_vina_seed") is not None
            else translate_text("NO DECLARADA")
        )
        origen_txt = _seed_origin_label(ejemplo)
        semillas = (
            f"- {translate_text('Todas las filas')} ({n_filas}/{n_filas}): "
            f"{translate_text('semilla efectiva')}: {eff_txt} · "
            f"{translate_text('semilla observada')}: {obs_txt} · "
            f"{translate_text('origen')}: {origen_txt}. "
            f"{translate_text('El detalle fila a fila consta en `rows.csv`.')}"
        )
    else:
        ordenadas = sorted(moleculas, key=lambda r: r["source_row_index"])
        lineas_semillas = [
            f"- {r['source_row_index'] + 1}: "
            + (str(r["effective_vina_seed"]) if r.get("effective_vina_seed") else translate_text("semilla no reconstruible"))
            + " · "
            + _seed_origin_label(r)
            + " · "
            + _observed_seed_label(r)
            for r in ordenadas[:MAX_PDF_ROWS]
        ]
        if len(ordenadas) > MAX_PDF_ROWS:
            lineas_semillas.append(
                f"- {translate_text('Se muestran las primeras')} {MAX_PDF_ROWS} "
                f"({len(ordenadas)} {translate_text('en total')}). "
                f"{translate_text('El detalle fila a fila consta en `rows.csv`.')}"
            )
        else:
            lineas_semillas.append(f"- {translate_text('El detalle fila a fila consta en `rows.csv`.')}")
        semillas = "\n".join(lineas_semillas)
    return f"""# {translate_text('Paquete de evidencia auditada de cohorte')} · {evidencia['cohort_name']}

{translate_text('Paquete')}: `{raiz}`
{translate_text('Corrida')}: `{evidencia['run_id']}`  ·  {translate_text('estado')}: `{evidencia['run_status']}`
{translate_text('Huella de cohorte')}: `{evidencia['cohort_fingerprint']}`
{translate_text('Huella de corrida')}: `{evidencia['run_fingerprint']}`

## {translate_text('Qué es esto')}

{contraparte}

## {translate_text('Cómo verificarlo')}

```
python scripts/verify_dossier_package.py <este-archivo>.zip
```

{mismo_verificador}

{resultado_invalido}

## {translate_text('Los tres ciclos de hash')}

- {ciclo_zip}
- {ciclo_checksums}
- {ciclo_manifest}

## {translate_text('Qué hay dentro')}

- {translate_text('`dossier.pdf` — la lectura humana.')}
- {translate_text('`cohort.json` — la cohorte congelada (definición normalizada y procedencia).')}
- {translate_text('`preflight.json` — el veredicto de comprobación previa, con TODAS las filas.')}
- {translate_text('`run.json` — la corrida: configuración efectiva, receptor, estado, contadores.')}
- {translate_text('`evidence.json` — este resumen científico completo.')}
- {translate_text('`rows.csv` — una línea por fila de trabajo.')}
- {translate_text('`inputs/` — el archivo original tal como se subió, y el receptor preparado.')}
- `manifest.json` · `checksums.sha256`

{artefactos_ausentes}

## {translate_text('Cobertura')}

- {translate_text('Filas en el archivo')}: {cobertura['source_rows']}
- {translate_text('Elegibles')}: {cobertura['eligible_rows']}
- {translate_text('Moléculas únicas acopladas')}: {cobertura['unique_molecules_executed']}
- {translate_text('Completadas')}: {cobertura['completed_rows']} · {translate_text('fallidas')}: {cobertura['failed_rows']} ·
  {translate_text('no evaluadas')}: {cobertura['not_evaluated_rows']} · {translate_text('duplicados reutilizados')}:
  {cobertura['duplicate_reused_rows']}
- Métricas etiquetadas: {estado_metricas}

## {translate_text('Semilla efectiva por fila')}

{semillas}

## {translate_text('Qué NO garantiza')}

- {validez_no_garantizada}
- {sin_ranking}
- {sin_reproducibilidad}
""".encode("utf-8")


def construir_paquete_cohorte(
    *,
    evidencia: dict[str, Any],
    pdf_bytes: bytes,
    cohort: Any,
    run: Any,
    artefactos: list[ArchivoPaquete] | None = None,
) -> tuple[bytes, list[Any], str]:
    """
    Arma el ZIP de la cohorte sobre el núcleo compartido.

    Decide QUÉ va dentro; el CÓMO —manifiesto, checksums, escritura
    determinista— lo pone `empaquetar`, el mismo que usa el dossier de caso.
    """
    evidencia = traducir_dossier(evidencia, current_locale())
    raiz = raiz_paquete_cohorte(cohort.name, run.id)

    archivos: list[ArchivoPaquete] = [
        ArchivoPaquete("dossier.pdf", pdf_bytes, "lectura_humana",
                       "application/pdf", "services.cohort.dossier"),
        ArchivoPaquete("cohort.json", _json_canonico({
            "id": str(cohort.id),
            "name": cohort.name,
            "status": cohort.status,
            "schema_version": cohort.schema_version,
            "cohort_fingerprint": cohort.cohort_fingerprint,
            "normalized_study": cohort.normalized_study_json,
            "provenance": cohort.provenance_json,
            "source": {
                "filename": cohort.source_filename,
                "content_type": cohort.source_content_type,
                "sha256": cohort.source_sha256,
                "size_bytes": cohort.source_size_bytes,
            },
        }), "cohorte", "application/json", "core.models.CohortORM"),
        ArchivoPaquete("preflight.json", _json_canonico(cohort.preflight_snapshot_json),
                       "comprobacion_previa", "application/json",
                       "cohorts.preflight_snapshot_json"),
        ArchivoPaquete("run.json", _json_canonico({
            "id": str(run.id),
            "status": run.status,
            "cohort_fingerprint": run.cohort_fingerprint,
            "run_fingerprint": run.run_fingerprint,
            "effective_config": run.effective_config_json,
            "receptor_provenance": run.receptor_provenance_json,
            "total_rows": run.total_rows,
            "eligible_rows": run.eligible_rows,
            "completed_rows": run.completed_rows,
            "failed_rows": run.failed_rows,
            "not_evaluated_rows": run.not_evaluated_rows,
            "created_at": str(run.created_at) if run.created_at else None,
            "started_at": str(run.started_at) if run.started_at else None,
            "finished_at": str(run.finished_at) if run.finished_at else None,
            "last_error": run.last_error,
        }), "corrida", "application/json", "core.models.CohortRunORM"),
        ArchivoPaquete("evidence.json", _json_canonico(evidencia),
                       "evidencia", "application/json", "services.cohort.evidence"),
        ArchivoPaquete("rows.csv", _rows_csv(evidencia["molecules"]),
                       "evidencia", "text/csv", "services.cohort.evidence"),
    ]

    # ── El archivo original, tal como se subió ───────────────────────
    fuente = bytes(cohort.source_bytes) if cohort.source_bytes else None
    archivos.append(ArchivoPaquete(
        path=f"inputs/{sanitizar(cohort.source_filename, maximo=80)}",
        datos=fuente,
        rol="inputs",
        media_type=cohort.source_content_type or "application/octet-stream",
        fuente="cohorts.source_bytes",
        estado=Estado.REGISTRADO.value if fuente else Estado.NO_DISPONIBLE.value,
        razon=None if fuente else "La cohorte no conserva el archivo original.",
    ))

    # ── El receptor preparado CONGELADO ─────────────────────────────
    # Los bytes vienen de la corrida, no del disco: el `.pdbqt` del catálogo es
    # mutable y podría haberse repreparado desde entonces. El SHA-256 del
    # manifiesto tiene que coincidir con el que la corrida congeló.
    receptor_bytes = bytes(run.receptor_prepared_bytes) if run.receptor_prepared_bytes else None
    archivos.append(ArchivoPaquete(
        path="inputs/receptor_prepared.pdbqt",
        datos=receptor_bytes,
        rol="inputs",
        media_type="chemical/x-pdbqt",
        fuente="cohort_runs.receptor_prepared_bytes",
        estado=Estado.REGISTRADO.value if receptor_bytes else Estado.NO_DISPONIBLE.value,
        razon=None if receptor_bytes else (
            "Esta corrida es anterior al congelado del receptor y no conserva sus bytes. "
            "No se sustituye por el archivo del catálogo: podría haberse repreparado."
        ),
    ))

    archivos.extend(artefactos or [])
    archivos.append(ArchivoPaquete(
        "README.md", _readme_cohorte(evidencia, raiz), "lectura_humana",
        "text/markdown", "services.cohort.dossier",
    ))

    return empaquetar(
        raiz=raiz,
        archivos=archivos,
        manifiesto_extra={
            "cohort_dossier_contract": COHORT_DOSSIER_CONTRACT,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "cohort_id": str(cohort.id),
            "run_id": str(run.id),
            "cohort_fingerprint": run.cohort_fingerprint,
            "run_fingerprint": run.run_fingerprint,
        },
    )
