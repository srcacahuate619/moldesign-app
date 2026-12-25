import io
import os
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape
from rdkit import Chem
from core.i18n import current_locale, translate_text
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import inch, cm
from reportlab.lib.utils import ImageReader
from reportlab.platypus import (
    CondPageBreak, KeepTogether, SimpleDocTemplate, Paragraph as _ReportLabParagraph,
    Spacer, Table as _ReportLabTable, TableStyle,
)
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from core.models import MoleculeORM, EvaluationResultORM
from core.version import APP_VERSION
from scoring.eficiencia import KCAL_POR_UNIDAD_LOG
from services.pdf_glifos import sin_glifos_ausentes
from services.dossier.pdf import _fuentes_de_texto, fuente_de_cursiva
from services.blockchain.certificate_context import generate_physiological_context
from services.blockchain.evidence_summary import build_evidence_summary
from services.docking.selectividad_margen import (
    ESCALA_DE_MARGEN,
)
from services.blockchain.contactos_residuo import NOTA_DE_LOS_CONTACTOS, compute_residue_interactions, residuos_en_contacto
from services.targets.calibracion import estado_de_calibracion
from services.targets.titulo_del_deposito import nombre_completo_del_receptor
from services.blockchain.certificate_figures import (
    LEYENDA_DEL_DIAGRAMA,
    generate_2d_interaction_diagram,
    primera_pose,
    generate_energy_profile_plot,
    generate_shap_image,
    get_2d_image,
)

# ═════════════════════════════════════════════════════════════════════════════
# DESIGN TOKENS — paleta centralizada (disciplina Hallmark: sin improvisar color
# a mitad del render; todo token con nombre).
# Validez científica primero: los tokens solo afectan presentación, nunca datos.
# ═════════════════════════════════════════════════════════════════════════════
BRAND      = colors.HexColor("#2563eb")   # azul MolDesign — acento de marca
BRAND_DARK = colors.HexColor("#1e40af")   # azul profundo — títulos de sección
INK        = colors.HexColor("#0f172a")   # casi negro — cuerpo principal
SLATE      = colors.HexColor("#475569")   # gris pizarra — texto secundario
SLATE_LT   = colors.HexColor("#64748b")   # gris medio — notas y footer (4,8:1 sobre blanco; el #94a3b8 anterior daba 2,6:1)
LINE       = colors.HexColor("#e2e8f0")   # borde de tablas
HEAD_BG    = colors.HexColor("#f1f5f9")   # fondo de cabecera de tabla
GOOD       = colors.HexColor("#15803d")   # verde — PASA / SEGURO
WARN       = colors.HexColor("#b45309")   # ámbar — precaución
BAD        = colors.HexColor("#b91c1c")   # rojo — FALLA / RIESGO
PAPER      = colors.white                 # fondo del documento

# Logo MolDesign para marca de agua gigante centrada en cada hoja.
# Candidatos en orden: assets del backend (self-contained) → repo frontend →
# rutas docker/compose.
_LOGO_CANDIDATES = [
    Path(__file__).resolve().parent.parent.parent / "assets" / "logo.png",
    Path(__file__).resolve().parents[3] / "frontend" / "public" / "logo.png",
    Path("/app/assets/logo.png"),
]
_LOGO_WATERMARK_CACHE = None

def _get_logo_watermark():
    """Devuelve un ImageReader del logo con alpha ~8% (marca de agua sutil
    pero legible por encima del contenido). Cacheado por proceso."""
    global _LOGO_WATERMARK_CACHE
    if _LOGO_WATERMARK_CACHE is not None:
        return _LOGO_WATERMARK_CACHE
    try:
        from PIL import Image as PILImage
        for p in _LOGO_CANDIDATES:
            if os.path.exists(p):
                img = PILImage.open(p).convert("RGBA")
                r, g, b, a = img.split()
                a = a.point(lambda v: int(v * 0.08))
                img = PILImage.merge("RGBA", (r, g, b, a))
                buf = io.BytesIO()
                img.save(buf, format="PNG")
                buf.seek(0)
                _LOGO_WATERMARK_CACHE = ImageReader(buf)
                return _LOGO_WATERMARK_CACHE
    except Exception:
        pass
    _LOGO_WATERMARK_CACHE = False
    return None

def _ajustar_a_ancho(cabeza: str, resto: str, fuente: str, tamano: float, ancho: float) -> str:
    """`cabeza + resto` dentro de `ancho` pt, acortando sólo la `cabeza` con «…».

    El `resto` (afinidad, estado) es lo que el pie existe para decir y no se
    toca; la cabeza es el nombre largo del receptor, que ya está completo en la
    primera página.
    """
    if pdfmetrics.stringWidth(cabeza + resto, fuente, tamano) <= ancho:
        return cabeza + resto
    disponible = ancho - pdfmetrics.stringWidth(resto + "…", fuente, tamano)
    corte = len(cabeza)
    while corte > 1 and pdfmetrics.stringWidth(cabeza[:corte], fuente, tamano) > disponible:
        corte -= 1
    return cabeza[:corte].rstrip() + "…" + resto


#: Cómo se nombra, en la nota de cofactores, cada categoría de especie que la preparación conserva junto al sitio.
_CATEGORIA_CONSERVADA = {"organic_cofactor": "cofactor orgánico", "metal": "ion metálico"}


def _especies_conservadas(preparacion: dict) -> list[str]:
    """Metales y cofactores que el receptor de la corrida conserva junto al sitio, tal como los registró la preparación."""
    from services.blockchain.evidence_summary import _value

    diff = _value(preparacion, "species_diff")
    cerca = _value(diff, "near_site") if isinstance(diff, dict) else None
    conservadas = _value(cerca, "preserved") if isinstance(cerca, dict) else None
    if not isinstance(conservadas, list):
        return []
    nombres = []
    for especie in conservadas:
        categoria = _CATEGORIA_CONSERVADA.get(str(_value(especie, "category")))
        if categoria is None or not _value(especie, "name"):
            continue
        nombres.append(f"{_value(especie, 'name')} {_value(especie, 'chain')}:{_value(especie, 'residue_number')} "
                       f"({translate_text(categoria)})")
    return nombres


def _nota_de_cofactores(eval_result, mol) -> str:
    """Qué dice la metodología de los cofactores, sin confundir «vacía» con «ausente» ni la lista con lo que se conservó.

    Los cofactores son los que conservó la corrida, no los que declara la diana:
    hasta el arreglo de MET-01 (2026-10-11) la evaluación descartaba la lista de la
    diana y acoplaba sin el metal, y la metodología describía un receptor que no se
    usó.

    SCI-A-068: una lista vacía registrada por la corrida es una decisión (no se
    conservó ningún cofactor) y se imprimía «sin whitelist registrada», que es lo
    que se dice cuando la corrida no la registró. Y cuando la lista viene de la
    diana, no de la corrida, se dice de dónde sale.

    Caza 1, A01: «ninguno conservado» era la lista declarada (`cofactors_whitelist`), no lo que el receptor conservó: en 4NY4 la
    lista iba vacía y el receptor conservaba el hemo, que el dossier nombra y coordinado por el ligando. Ahora la nota dice las
    dos cosas, cada una con su nombre.
    """
    from services.blockchain.evidence_summary import _value

    protocolo = getattr(eval_result, "docking_protocol", None) or {}
    preparacion = _value(_value(protocolo, "execution_provenance") or {}, "receptor_prep") or {}
    conservadas = _especies_conservadas(preparacion)
    # Los literales traducibles van en variables sueltas: dentro de una suma con partes dinámicas el auditor del catálogo los
    # toma por fragmentos y da por muertas sus entradas.
    receptor_conserva = translate_text("el receptor de la corrida conserva")
    conservado = f"; {receptor_conserva}: {', '.join(conservadas)}" if conservadas else ""
    if isinstance(preparacion, dict) and "cofactors_whitelist" in preparacion:
        lista = list(preparacion.get("cofactors_whitelist") or [])
        if not lista:
            declarada = translate_text("lista declarada: vacía (la corrida registró una lista vacía)")
        else:
            etiqueta = translate_text("lista declarada")
            declarada = f"{etiqueta}: {', '.join(str(item) for item in lista)}"
        return declarada + conservado
    de_la_diana = list(getattr(getattr(mol, "target", None), "cofactors_whitelist", None) or [])
    if de_la_diana:
        de_la_diana_texto = translate_text(
            f"lista de la diana (la corrida no registró la suya): {', '.join(str(item) for item in de_la_diana)}")
        return de_la_diana_texto + conservado
    sin_lista = translate_text("la corrida no registró la lista de cofactores")
    return sin_lista + conservado


def _nota_de_validez_fisica(resumen: dict) -> str:
    """La nota de validez fisica que corresponde a ESTA corrida.

    Decia siempre «la version actual no ejecuta un validador geometrico de poses
    en produccion», que desde P0-A es falso: el validador corre por pose y su
    veredicto vive en `structural_evidence`. El mismo defecto ya se corrigio en
    el dossier y en el resumen (`evidence_summary`); aqui quedaba la frase
    impresa a mano. Sin validacion ejecutada se dice que NO se evaluo (y que eso
    no dice nada de las poses); con ella, se remite al veredicto y se recuerda
    su limite.
    """
    validez = resumen.get("physical_validity") or {}
    if validez.get("status") in (None, "not_evaluated"):
        return translate_text(
            "· <b>Validez fisica:</b> En esta corrida los controles de quimica y geometria no se evaluaron "
            "(la corrida es anterior a esa etapa o el validador no llego a emitir veredicto). "
            "Eso no dice nada sobre las poses: ausencia de evaluacion no es ausencia de choques, "
            "enlaces imposibles o artefactos de preparación.<br/><br/>"
        )
    return (
        translate_text(
            f"· <b>Validez fisica:</b> Los controles de quimica y geometria de las poses se describen en su seccion "
            f"(estado: {translate_text(str(validez.get('label') or 'sin datos'))}). Superarlos no demuestra validez experimental ni descarta artefactos "
            "de preparacion, y «requiere revision» no es una pose aprobada.<br/><br/>"
        )
    )


#: La nota al pie de la tabla de anti-dianas cuando alguna cruza el umbral con el sitio sin adjudicar en el panel
#: (D-09 de la investigación de 1.0.4; el mismo aviso que `selectivity.AVISO_SITIO_NO_ADJUDICADO`).
_NOTA_PDF_SITIO_NO_ADJUDICADO = (
    "<i>† Sitio no adjudicado: no se ha comprobado que la caja corresponda al sitio del mecanismo de ese riesgo, "
    "así que la lectura refleja sólo el score de Vina en esa caja.</i>"
)


#: Cada frase en su propio literal: el catálogo inglés traduce por frase, y
#: `scripts/auditar_catalogo_i18n.py` sólo reconoce como viva una entrada que
#: aparece entera en el código. Con las dos frases en un único literal, las dos
#: quedaban como claves muertas.
_VALIDEZ_FISICA_SIN_VEREDICTO = (
    "<b>Validez física:</b> en esta corrida los controles de química y geometría no "
    "llegaron a emitir veredicto, y esa ausencia no habla de las poses."
)
_LIMITE_DEL_ANALISIS_GEOMETRICO = (
    "El análisis geométrico externo debe documentarse antes de cálculos posteriores "
    "o decisiones experimentales."
)


def _frase_de_validez_fisica_en_metodologia(resumen: dict) -> str:
    """La frase de validez fisica de la metodologia, condicionada a ESTA corrida.

    `_nota_de_validez_fisica` (arriba) y `evidence_summary` ya se corrigieron
    para no negar el validador que corre desde P0-A. Esta frase quedo impresa a
    mano en la seccion de metodologia y seguia diciendo «no evaluada en esta
    version de produccion» dentro del MISMO PDF cuya matriz imprime el
    veredicto. Un informe que se contradice a si mismo no transfiere nada, y
    encima firma la contradiccion con su SHA-256. Lo midio SCI-A-008 de la
    auditoria de ciencia.

    El limite —que el analisis geometrico externo hay que documentarlo antes de
    un calculo posterior— es cierto en las dos ramas y se conserva en ambas.
    """
    validez = resumen.get("physical_validity") or {}
    if validez.get("status") in (None, "not_evaluated"):
        return _VALIDEZ_FISICA_SIN_VEREDICTO + " " + _LIMITE_DEL_ANALISIS_GEOMETRICO
    return (
        "<b>Validez física:</b> los controles de química y geometría de esta corrida emitieron "
        f"veredicto ({translate_text(str(validez.get('label') or 'sin datos'))}) y su cobertura se "
        "detalla en su sección; superarlos no demuestra validez experimental ni descarta "
        "artefactos de preparación. "
    ) + _LIMITE_DEL_ANALISIS_GEOMETRICO


class NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        # La fuente inicial de cada página es la incrustada, no la Helvetica estándar (B6).
        if not kwargs.get("initialFontName"):
            kwargs["initialFontName"] = _fuentes_de_texto()[0]
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        num_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_chrome()
            self.draw_page_number(num_pages)
            canvas.Canvas.showPage(self)
        canvas.Canvas.save(self)

    def _draw_chrome(self):
        """Chrome por página: banda superior de marca + marca de agua gigante
        del logo centrada. Se dibuja DESPUÉS del contenido con alpha bajo, de
        modo que la marca de agua es un vestigio sutil y el texto se lee bien."""
        # Banda superior fina de marca (3 pt, azul MolDesign)
        self.saveState()
        self.setFillColor(BRAND)
        self.rect(0, A4[1] - 0.28*cm, A4[0], 0.28*cm, stroke=0, fill=1)
        self.restoreState()

        # Marca de agua gigante centrada (~55% del ancho de hoja)
        wm = _get_logo_watermark()
        if wm:
            try:
                self.saveState()
                w = A4[0] * 0.55
                h = w * (479.0 / 521.0)  # ratio del logo original
                x = (A4[0] - w) / 2.0
                y = (A4[1] - h) / 2.0
                self.drawImage(wm, x, y, width=w, height=h, mask="auto")
                self.restoreState()
            except Exception:
                pass

    def draw_page_number(self, page_count):
        self.saveState()
        self.setFont(_fuentes_de_texto()[0], 7)
        self.setFillColor(colors.HexColor("#64748b"))

        # Read metadata parameters if we cached them
        target_info = getattr(self, "target_info", "MolDesign Target")
        affinity_info = getattr(self, "affinity_info", "")
        score_info = getattr(self, "score_info", "")

        # Right page number
        page_text = translate_text(f"Página {self._pageNumber} de {page_count}")
        self.drawRightString(A4[0] - 1.5*cm, 0.8*cm, page_text)

        # Left executive summary. AMP-08: con el nombre largo de un receptor
        # (3F75) esta línea pisaba «Página 1 de 7», que va en la misma altura.
        # Se ajusta al ancho que deja el número de página; sólo se acorta la
        # parte del receptor, que la primera página imprime completa.
        ancho_disponible = (
            (A4[0] - 3.0*cm)
            - pdfmetrics.stringWidth(page_text, _fuentes_de_texto()[0], 7)
            - 0.6*cm
        )
        resto = f" | {affinity_info} | {score_info} | MolDesign"
        self.drawString(
            1.5*cm, 0.8*cm,
            _ajustar_a_ancho(target_info, resto, _fuentes_de_texto()[0], 7, ancho_disponible),
        )

        # Thin divider line
        self.setStrokeColor(colors.HexColor("#e2e8f0"))
        self.setLineWidth(0.5)
        self.line(1.5*cm, 1.1*cm, A4[0] - 1.5*cm, 1.1*cm)
        self.restoreState()

CO_CRYSTAL_LIGANDS = {
    "7E2Y": "5-HT (Serotonina)",
    "6B3J": "Exendin-P5 (Péptido)",
    "6X1A": "Danuglipron (PF-06882961)",
    "2P4E": "SBC-115076",
    "6U26": "Inhibidor Alostérico 11a",
    "3OSK": "Péptido MYPPPY (B7-1)",
    "3ERT": "4-Hidroxitamoxifeno (OHT)",
    "5L2I": "Palbociclib (Ibrance)",
    "2W96": "Palbociclib (CDK4/6)",
    "4JPS": "Alpelisib (BYL719)",
    "3O96": "Inhibidor Alostérico VIII",
    "3PP0": "SYR-475",
    "4ZZZ": "NMS-P118",
    "1HVY": "Raltitrexed (Tomudex)",
    "4I5I": "EX-527 (Selisistat)",
    "6D8X": "GW1929",
    "5IKR": "Ácido Mefenámico",
    "4RER": "Estaurosporina (STU)",
    "5VEW": "PF-06305591",
    "1ERE": "Estradiol (EST)",
    "4EKL": "Ipatasertib (0RF)"
}


def get_pubchem_names(smiles: str) -> tuple[str, str]:
    """Devuelve nombres disponibles localmente sin transmitir el SMILES.

    El certificado se genera como parte de la experiencia desktop y no puede
    enviar una molécula del usuario a PubChem de forma implícita. El nombre
    asignado por la persona ya se imprime en el certificado; para la etiqueta
    sistemática sólo se intenta el resolver local opcional de RDKit.
    """
    del smiles

    common_name = "N/A"
    iupac_name = "N/A"
    return common_name, iupac_name

# ── Marcadores que sobreviven a la extracción de texto ──────────────────────
#
# DOC 71, DEFECTO D2. El PDF usaba `·` (U+2022) como viñeta y se extraía como
# U+007F —el carácter DEL—: los marcadores de lista salían como caracteres de
# control. Perjudica búsqueda, copiado y lectores de pantalla, que es justo lo
# que un dossier no puede permitirse.
#
# La causa no es el texto sino la fuente. `font_path` apunta a
# `/usr/share/fonts/truetype/dejavu/...`, una ruta de Linux que en Windows
# —la plataforma real de este producto— nunca existe, así que se cae a Courier.
# Ni Courier ni Helvetica llevan el glifo del bullet en su codificación, y
# ReportLab lo sustituye.
#
# MEDIDO, no supuesto. Generando un PDF y extrayendo su texto con pypdf:
#
#     -   U+002D  sobrevive        ·   U+2022  ->  U+007F
#     *   U+002A  sobrevive        ⚠   U+26A0  ->  ■
#     ·   U+00B7  sobrevive        ▪   U+25AA  ->  ■
#     –   U+2013  sobrevive
#     →   U+2192  sobrevive        ✓   U+2713  sobrevive
#
# Se usa el punto medio: es el más parecido a una viñeta de los que sobreviven.
# La prueba `test_pdf_extraible.py` genera el documento y comprueba la
# extracción, así que no depende de que nadie recuerde esta lista.
VINETA = "·"

def generate_certificate_pdf(
    mol: MoleculeORM,
    eval_result: EvaluationResultORM,
    target_name: str,
    pose_sdf_content: str | None = None,
    receptor_pdb_content: str | None = None
) -> io.BytesIO:
    # Caza 1, A04: el nombre del catálogo es la primera línea del TITLE del depósito; si el depósito lo continúa, se completa. Un
    # receptor subido lleva el nombre que le puso la persona y no se toca.
    if getattr(mol, "target", None) and not (mol.target.pdb_id.upper().startswith("USR_") or mol.target.is_private):
        target_name = nombre_completo_del_receptor(target_name, receptor_pdb_content, mol.target.pdb_id) or target_name
    protected_text = {str(target_name)}
    identity_fields = {
        "name", "pdb_id", "chain", "smiles", "canonical_smiles", "smiles_hash",
        "id", "task_id", "celery_task_id", "receptor_path", "filename",
        "source_name", "model_used", "engine_used", "vina_version", "parsing_source",
        "description",
    }
    for obj in (mol, getattr(mol, "target", None), eval_result):
        if obj is None:
            continue
        for campo in identity_fields:
            valor = obj.get(campo) if isinstance(obj, dict) else getattr(obj, campo, None)
            if isinstance(valor, str):
                protected_text.add(valor)

    def _texto_de_presentacion(valor):
        if isinstance(valor, str):
            # Se traduce primero (el catálogo tiene las plantillas con su «⚠️») y se quita después lo que la fuente no
            # dibuja: un aviso heredado salía con cuadros negros delante (B1).
            return sin_glifos_ausentes(valor if valor in protected_text else translate_text(valor))
        if isinstance(valor, list):
            return [_texto_de_presentacion(item) for item in valor]
        if isinstance(valor, tuple):
            return tuple(_texto_de_presentacion(item) for item in valor)
        return valor

    def Paragraph(text, *args, **kwargs):
        return _ReportLabParagraph(_texto_de_presentacion(text), *args, **kwargs)

    def Table(data, *args, **kwargs):
        tabla = _ReportLabTable(_texto_de_presentacion(data), *args, **kwargs)
        # La fuente de una celda sin estilo es la Helvetica estándar; los estilos que se añadan después van encima.
        tabla.setStyle(TableStyle([("FONTNAME", (0, 0), (-1, -1), _fuentes_de_texto()[0])]))
        return tabla

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        rightMargin=1.5*cm, leftMargin=1.5*cm,
        topMargin=1.5*cm, bottomMargin=1.5*cm,
        # AMP-07/AMP-08: sin esto Title y Author salían «(anonymous)» y dos
        # documentos distintos no se distinguían en el visor ni en el gestor de
        # archivos.
        title=translate_text(f"Informe de evaluación · {mol.target.pdb_id.upper() if getattr(mol, 'target', None) else target_name}"),
        author="MolDesign",
        subject=translate_text("Informe de evaluación de una corrida (no es el dossier del caso)"),
    )

    styles = getSampleStyleSheet()
    # Las fuentes del documento son las incrustadas (Arial o su equivalente), no Helvetica ni Symbol: un visor sin la
    # métrica exacta dejaba huecos en ρ, ≤ y Å² (AMP-08; B6 medido en 14 de 14 informes). Arial tiene la misma métrica
    # que Helvetica, así que no cambia ninguna caja. Si el equipo no tiene ninguna TrueType se conserva Helvetica.
    _REGULAR, _NEGRITA = _fuentes_de_texto()
    _SUSTITUTOS = {"Helvetica": _REGULAR, "Helvetica-Bold": _NEGRITA, "Helvetica-Oblique": fuente_de_cursiva(),
                   "Helvetica-BoldOblique": _NEGRITA}
    for _estilo in styles.byName.values():
        for _atributo in ("fontName", "bulletFontName"):
            if hasattr(_estilo, _atributo):  # `ListStyle` no es de texto y no los tiene
                setattr(_estilo, _atributo, _SUSTITUTOS.get(getattr(_estilo, _atributo), getattr(_estilo, _atributo)))

    # DOC 71, DEFECTO E5. `allowWidows = 1` es el valor por defecto de ReportLab
    # y permite dejar la ULTIMA LINEA de un parrafo sola al principio de la
    # pagina siguiente. Es lo que producia «una frase de la seccion 9 cortada
    # entre paginas» y, encadenado con el apendice, una pagina con casi nada.
    #
    # Se apaga en la hoja de estilos entera, que es de donde heredan los
    # parrafos del documento. `allowOrphans` ya viene en 0 por defecto.
    for _estilo in styles.byName.values():
        if hasattr(_estilo, "allowWidows"):
            _estilo.allowWidows = 0
    # ── La fuente monoespaciada, buscada donde de verdad puede estar ────────
    #
    # DOC 71, DEFECTO D2, LA CAUSA. Aqui habia una sola candidata:
    # `/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf`. Es una ruta de
    # Linux, en Windows -la plataforma real de este producto- nunca existe, y el
    # documento se componia SIEMPRE con Courier, la Type1 incorporada.
    #
    # De ahi salia el sintoma que reporto la VM. MEDIDO extrayendo el texto del
    # PDF generado:
    #
    #     Courier / Helvetica (Type1)   «•» -> U+007F      «·» -> «·»
    #     Consolas / Courier New (TTF)  «•» -> «•»         «·» -> «·»
    #
    # Es decir: con una TrueType de verdad registrada el bullet sobrevive; era
    # la fuente incorporada la que lo perdia. Se arreglan las dos cosas por
    # separado -la vineta pasa a ser el punto medio, que sobrevive en todos los
    # casos, y la fuente se busca donde puede estar- porque depender de que un
    # glifo exista es una fragilidad que no hace falta correr.
    #
    # `⚠` (U+26A0) se extrae como U+0000 incluso con Consolas: no lo tiene
    # ninguna de estas fuentes. `test_pdf_extraible.py` lo impide.
    font_name = 'Courier'
    fuentes_mono = [
        # Windows: presentes desde Vista, no hay que empaquetar nada.
        os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "consola.ttf"),
        os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "cour.ttf"),
        # Linux, que es de donde venia la ruta original.
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
    ]
    for ruta_fuente in fuentes_mono:
        if not os.path.exists(ruta_fuente):
            continue
        try:
            registrada = os.path.splitext(os.path.basename(ruta_fuente))[0]
            pdfmetrics.registerFont(TTFont(registrada, ruta_fuente))
            font_name = registrada
            break
        except Exception:
            # Una fuente ilegible no puede tumbar el certificado: se prueba la
            # siguiente y, si ninguna sirve, queda Courier.
            continue
            pass

    title_style = ParagraphStyle(
        'MainTitle',
        parent=styles['Heading1'],
        fontSize=18,
        textColor=BRAND_DARK,
        alignment=1, # Center
        spaceAfter=4
    )

    subtitle_style = ParagraphStyle(
        'SubTitle',
        parent=styles['Normal'],
        fontSize=11,
        textColor=SLATE,
        alignment=1,
        spaceAfter=6
    )

    meta_style = ParagraphStyle(
        'MetaLine',
        parent=styles['Normal'],
        fontSize=8,
        textColor=SLATE_LT,
        alignment=1,
        spaceAfter=14
    )

    section_title_style = ParagraphStyle(
        'SectionTitle',
        parent=styles['Heading2'],
        fontSize=13,
        textColor=BRAND_DARK,
        spaceBefore=12,
        spaceAfter=8,
        borderPadding=(0,0,2,0),
        borderColor=BRAND,
        borderWidth=1,
        # `Heading2` no trae `keepWithNext` en esta versión de ReportLab: sin él, el título de una sección quedaba solo al pie
        # de la página y su contenido abría la siguiente (B4, 14 de 14 informes).
        keepWithNext=1,
    )

    xai_header_style = ParagraphStyle(
        'XaiHeaderStyle',
        parent=styles['Normal'],
        fontSize=10,
        textColor=INK,
        fontName=_NEGRITA,
        spaceAfter=4,
        alignment=0, # Left
        keepWithNext=1,
    )

    normal_style = styles['Normal']
    normal_style.fontSize = 9
    normal_style.leading = 13
    normal_style.textColor = INK

    mono_style = ParagraphStyle(
        'Mono',
        parent=styles['Normal'],
        fontName=font_name,
        fontSize=8,
        textColor=SLATE
    )

    story = []
    evidence_summary = build_evidence_summary(eval_result, getattr(mol, "target", None))

    # HEADER
    story.append(Paragraph("INFORME DE EVALUACIÓN", title_style))

    # Fecha real de la evaluación (no la de descarga). evaluated_at es la
    # autoridad temporal del pipeline; se formatea en UTC y en zona local.
    if eval_result.evaluated_at is not None:
        ev_tz = eval_result.evaluated_at
        if ev_tz.tzinfo is None:
            ev_tz = ev_tz.replace(tzinfo=timezone.utc)
        cert_date = ev_tz.strftime("%Y-%m-%d %H:%M:%S UTC")
        fecha_meta = f"Registro temporal de la evaluación: {cert_date} &nbsp;·&nbsp; MolDesign {APP_VERSION}"
    else:
        # `utcnow()` devuelve un datetime naive y esta deprecado; aqui la
        # cadena ya decia "UTC" a mano, asi que el texto no cambia -pero la
        # fuente deja de ser ambigua-. Misma familia que el defecto E3.
        cert_date = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        if current_locale() == "en":
            fecha_meta = (
                f"Report issue date (no evaluation timestamp recorded): {cert_date} "
                f"&nbsp;·&nbsp; MolDesign {APP_VERSION}"
            )
        else:
            fecha_meta = (
                f"Fecha de emisión del informe (sin sello temporal de evaluación): {cert_date} "
                f"&nbsp;·&nbsp; MolDesign {APP_VERSION}"
            )

    story.append(Paragraph("Evidencia, reproducibilidad, supuestos, controles e incertidumbres", subtitle_style))
    story.append(Paragraph(fecha_meta, meta_style))
    # AMP-07. Este documento y el dossier del caso se titulaban igual y cada uno
    # se presentaba como «el» documento. Aquí se dice qué es y cuál es el otro:
    # el informe describe UN resultado de molécula; el dossier agrupa el caso
    # (contexto, decisiones vigentes e históricas, procedencia y el paquete
    # verificable). La corrida se identifica para poder cruzarlos.
    _corrida = getattr(eval_result, "task_id", None) or getattr(eval_result, "celery_task_id", None)
    story.append(Paragraph(
        translate_text(
            (f"Corrida: <font name='{font_name}'>{_corrida}</font>. " if _corrida else "Corrida no identificada en el resultado. ")
            + "Este informe describe el resultado de una molécula en una corrida. "
            "El <b>dossier del caso</b> (contexto, decisiones, procedencia y paquete verificable) es otro documento: "
            "se obtiene desde el informe del caso."
        ),
        ParagraphStyle('Identidad', parent=normal_style, fontSize=8, leading=11, textColor=SLATE, spaceAfter=10),
    ))

    # EXECUTIVE EVIDENCE SUMMARY - first-page decision surface. El dossier
    # describe una corrida; no califica si la molécula es un "buen fármaco".
    status_colors = {"ready": GOOD, "review": WARN, "incomplete": BAD}
    evidence_color = status_colors[evidence_summary["status"]]
    model_context = evidence_summary["model_context"]
    domain_label = (
        "dentro del dominio declarado" if model_context["in_domain"] is True
        else "fuera del dominio declarado" if model_context["in_domain"] is False
        else "dominio no informado"
    )
    model_label = " / ".join(
        str(value) for value in (model_context["engine"], model_context["model"]) if value
    ) or translate_text("motor y modelo no informados")
    dimension_colors = {
        "available": GOOD,
        "review": WARN,
        # SCI-A-059: un control fallido no es una comprobación pendiente. Antes
        # llegaba aquí aplanado a `review` y se pintaba del ámbar de «falta
        # mirarlo», no del rojo de «falló».
        "failed": BAD,
        "missing": BAD,
        "not_evaluated": SLATE,
    }
    next_action = evidence_summary["next_action"]
    action_color = {"proceed": GOOD, "review": WARN, "abstain": BAD}[next_action["status"]]

    story.append(Paragraph("Propósito del informe", section_title_style))
    story.append(Paragraph(
        "Este documento responde qué evidencia computacional produjo la corrida, qué partes son reproducibles, "
        "qué supuestos hizo, qué controles superó, qué incertidumbres permanecen y qué sería justificable hacer después. "
        "No responde si la molécula es un buen fármaco.",
        normal_style,
    ))

    story.append(Paragraph("Conclusión operativa de la corrida", section_title_style))
    story.append(Paragraph(
        # SCI-A-026: rótulo y resumen se traducen por separado; la línea entera no
        # tiene plantilla y salía en castellano en el informe inglés.
        f"<font color='{evidence_color.hexval()}'><b>{translate_text(evidence_summary['label'])}</b></font> - "
        f"{translate_text(evidence_summary['summary'])}",
        normal_style,
    ))
    story.append(Paragraph(
        f"<font color='{action_color.hexval()}'><b>SIGUIENTE ACCIÓN JUSTIFICABLE: {next_action['label']}</b></font><br/>"
        f"{next_action['detail']}",
        ParagraphStyle('NextAction', parent=normal_style, borderColor=action_color, borderWidth=0.8, borderPadding=7, spaceBefore=6, spaceAfter=8),
    ))

    story.append(Paragraph("Matriz de evidencia por dimensión", section_title_style))
    evidence_rows = [["Dimensión", "Estado", "Evidencia o límite observado"]]
    for dimension in evidence_summary["dimensions"]:
        color = dimension_colors[dimension["status"]]
        evidence_rows.append([
            Paragraph(f"<b>{dimension['label']}</b>", normal_style),
            Paragraph(f"<font color='{color.hexval()}'><b>{dimension['status_label']}</b></font>", normal_style),
            Paragraph(dimension["detail"], normal_style),
        ])
    evidence_table = Table(
        evidence_rows,
        colWidths=[125, 115, 250],
        repeatRows=1,
    )
    evidence_table.setStyle(TableStyle([
        ('GRID', (0, 0), (-1, -1), 0.5, LINE),
        ('BACKGROUND', (0, 0), (-1, 0), HEAD_BG),
        ('FONTNAME', (0, 0), (-1, 0), _NEGRITA),
        ('BACKGROUND', (0, 1), (0, -1), colors.HexColor('#f8fafc')),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('PADDING', (0, 0), (-1, -1), 5),
    ]))
    story.append(evidence_table)

    # ── Supuestos e incertidumbres: una fila por ítem (CAS-06 / AMP-04) ────
    #
    # Esto era UNA fila con dos celdas que concatenaban todos los supuestos
    # y todas las incertidumbres con <br/>. ReportLab fragmenta tablas ENTRE
    # filas, nunca DENTRO de una: con los avisos que un ensemble duplica por
    # conformación, la fila medía 5336 puntos contra un marco de ~745, y el
    # documento moría con LayoutError en vez de paginar (HTTP 500 al pedir
    # el PDF desde el historial).
    #
    # Una fila por PAR de ítems se fragmenta entre páginas de forma nativa y
    # el encabezado reaparece en cada página (repeatRows=1). NADA se recorta
    # para caber: si un aviso entró a la corrida, sale en el documento.
    assumptions = list(evidence_summary["assumptions"])
    uncertainty_items = list(evidence_summary["uncertainties"] or [
        "No se registraron incertidumbres adicionales a las limitaciones generales del protocolo."
    ])
    assumption_headers = translate_text("Supuestos registrados | Incertidumbres abiertas").split(" | ")
    filas_supuestos = [
        [
            Paragraph(f"- {assumptions[i]}", normal_style) if i < len(assumptions) else "",
            Paragraph(f"- {uncertainty_items[i]}", normal_style) if i < len(uncertainty_items) else "",
        ]
        for i in range(max(len(assumptions), len(uncertainty_items)))
    ]
    story.append(KeepTogether([
        Paragraph("Supuestos e incertidumbres abiertas", section_title_style),
        Table(
            [
                [
                    Paragraph(f"<b>{assumption_headers[0]}</b>", normal_style),
                    Paragraph(f"<b>{assumption_headers[1]}</b>", normal_style),
                ],
            ]
            + filas_supuestos,
            colWidths=[245, 245],
            repeatRows=1,
            style=TableStyle([
                ('GRID', (0, 0), (-1, -1), 0.5, LINE),
                ('BACKGROUND', (0, 0), (-1, 0), HEAD_BG),
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('PADDING', (0, 0), (-1, -1), 5),
            ]),
        ),
    ]))

    # TARGET SECTION
    target_heading = Paragraph("Receptor Biológico (Target)", section_title_style)
    cal_target = estado_de_calibracion(getattr(mol, "target", None))
    rho_val = ""
    cal_warning_paragraph = None
    if cal_target.spearman_rho is not None and cal_target.spearman_rho != 0 and cal_target.respaldo:
        _respaldo = cal_target.respaldo
        _en = current_locale() == "en"
        _rho_txt = f"{cal_target.spearman_rho:.2f}"
        _ic95 = _respaldo.get("ic95")
        if isinstance(_ic95, (list, tuple)) and len(_ic95) == 2:
            _ci_label = "95% CI" if _en else "IC 95 %"
            _rho_txt += f", {_ci_label} [{float(_ic95[0]):.2f}; {float(_ic95[1]):.2f}]"
        if _respaldo.get("n") is not None:
            _rho_txt += f", n = {_respaldo['n']}"
        if _respaldo.get("panel"):
            _rho_txt += f", panel {_respaldo['panel']}"
        _protocolo = _respaldo.get("protocolo")
        if isinstance(_protocolo, dict):
            _piezas = []
            if _protocolo.get("exhaustiveness") is not None:
                _ex_label = "exhaustiveness" if _en else "exhaustividad"
                _piezas.append(f"{_ex_label} {_protocolo['exhaustiveness']}")
            if _protocolo.get("num_poses") is not None:
                _piezas.append(f"{_protocolo['num_poses']} poses")
            if _protocolo.get("semilla") is not None:
                _seed_label = "seed" if _en else "semilla"
                _piezas.append(f"{_seed_label} {_protocolo['semilla']}")
            if _piezas:
                _proto_label = "protocol" if _en else "protocolo"
                _rho_txt += f", {_proto_label} " + ", ".join(_piezas)
        elif _protocolo:
            _proto_label = "protocol" if _en else "protocolo"
            _rho_txt += f", {_proto_label} {_protocolo}"
        rho_val = f" | <b>Spearman ρ:</b> {_rho_txt}"
    elif getattr(cal_target, "advertencia", ""):
        cal_warning_paragraph = Paragraph(
            f"<font color='#b45309'><b>{translate_text('Calibración del receptor')}:</b> "
            f"{translate_text(cal_target.advertencia)}</font>",
            normal_style,
        )

    ref_ligand = CO_CRYSTAL_LIGANDS.get(mol.target.pdb_id.upper() if mol.target else "", "N/A")
    if ref_ligand != "N/A":
        ref_ligand = translate_text(ref_ligand)
        ref_str = translate_text(f" | <b>Ligando Co-cristalizado:</b> {ref_ligand}")
    else:
        ref_str = ""

    # Caza 1, A08: el identificador de un receptor subido (USR_…) lo inventa la aplicación; llamarlo «PDB ID» lo hacía pasar por un
    # código del Protein Data Bank.
    _es_subido = bool(mol.target and (mol.target.pdb_id.upper().startswith("USR_") or mol.target.is_private))
    target_identity = Paragraph(
        f"<b>{translate_text('ID del receptor') if _es_subido else 'PDB ID'}:</b> "
        f"{mol.target.pdb_id.upper() if mol.target else 'N/A'} | "
        f"<b>{translate_text('Nombre')}:</b> {target_name}{rho_val}{ref_str}",
        normal_style,
    )

    # QA Check on Target Origin
    is_custom = mol.target and (mol.target.pdb_id.upper().startswith("USR_") or mol.target.is_private)
    if is_custom:
        qa_banner = (
            "<font color='#b45309'><b>[SISTEMA: ARCHIVO DE USUARIO]</b> "
            "La estructura fue aportada por el usuario. No se infieren operaciones de protonación o minimización que no estén registradas.</font>"
        )
    elif evidence_summary["target_readiness"] == "listo":
        qa_banner = (
            "<font color='#16a34a'><b>[SISTEMA: LISTO PARA EVALUAR]</b> "
            "El receptor está preparado y dispone de grid y referencias estructurales. Esto no implica validación experimental.</font>"
        )
    else:
        qa_banner = (
            "<font color='#b45309'><b>[SISTEMA: REVISAR PREPARACIÓN]</b> "
            "El inventario del receptor no permite afirmar que preparación, grid y hotspots estén completos.</font>"
        )
    # Flag de control: usa la ruta de penalización ADME ignorada (is_control).
    if getattr(eval_result, "is_control", False):
        qa_banner += " <font color='#7c3aed'><b>[CONTROL]</b> Molécula de control: las penalizaciones ADME se ignoran por diseño en este modo.</font>"
    target_block = [
        target_heading,
        target_identity,
    ]
    if cal_warning_paragraph is not None:
        target_block.extend([Spacer(1, 3), cal_warning_paragraph])
    target_block.extend([
        Spacer(1, 4),
        Paragraph(qa_banner, normal_style),
        Spacer(1, 6),
    ])
    story.append(KeepTogether(target_block))

    from services.targets.context_localization import physiological_description

    target_desc = physiological_description(mol.target)
    # Una description genérica del seed ("Target pre-curado...") o los fallbacks
    # del fetch NO son contexto fisiológico: en ese caso se genera el contexto
    # a partir de los headers del PDB local.
    _generic_prefixes = (
        "Target pre-curado para virtual screening offline",
        "Target pre-curado de la libreria offline",
        "Target pre-curado offline",
        "Target pre-curado (",
        "Descripción fisiológica no disponible.",
        "Receptor Biológico PDB:",
    )
    _desc_is_generic = (
        not target_desc
        or any(target_desc.startswith(p) for p in _generic_prefixes)
    )
    if _desc_is_generic:
        target_desc = translate_text(generate_physiological_context(
            mol.target.pdb_id if mol.target else "7E2Y", receptor_pdb_content))
    # External annotations and researcher input are data, not catalogue messages.
    story.append(_ReportLabParagraph(
        f"<b>{translate_text('Contexto Fisiológico:')}</b> {escape(target_desc or '')}", normal_style))
    story.append(Spacer(1, 10))

    # MOLECULE SECTION
    story.append(Paragraph("Detalles de la Molécula", section_title_style))

    # Fetch common and IUPAC name from PubChem
    common_name, iupac_name = get_pubchem_names(mol.smiles)
    # Caza 1, A07: la aplicación no consulta PubChem (funciona sin red y no envía la molécula): «N/A» no decía por qué faltaba.
    _NO_CONSULTADO = translate_text("No consultado (MolDesign no consulta PubChem)")
    common_name = _NO_CONSULTADO if common_name == "N/A" else common_name
    iupac_name = _NO_CONSULTADO if iupac_name == "N/A" else iupac_name
    protected_text.update(value for value in (common_name, iupac_name) if value)

    # IUPAC Truncation to avoid visual table overflow
    if iupac_name and len(iupac_name) > 80:
        iupac_name = iupac_name[:77] + "..."

    mol_info_data = [
        [Paragraph("<b>Nombre Asignado:</b>", normal_style), Paragraph(mol.name or f"{translate_text('Ligando')} {mol.smiles_hash[:8]}", normal_style)],
        [Paragraph("<b>Nombre Común (PubChem):</b>", normal_style), Paragraph(common_name, normal_style)],
        [Paragraph("<b>Nombre Sistemático (IUPAC):</b>", normal_style), Paragraph(iupac_name, normal_style)],
        [Paragraph("<b>ID de Sistema:</b>", normal_style), Paragraph(str(mol.id), mono_style)],
        [Paragraph("<b>SMILES Hash:</b>", normal_style), Paragraph(mol.smiles_hash, mono_style)],
        [Paragraph("<b>Estructura SMILES:</b>", normal_style), Paragraph(mol.smiles, mono_style)]
    ]

    # La tabla de datos y la imagen 2D van lado a lado en 490 pt (el ancho útil menos el relleno de la tabla externa). La
    # tabla anidada medía 140 + 350 = 490 pt dentro de una celda de 350: se desbordaba bajo la imagen, que es opaca y
    # tapaba el hash y el SMILES (F1, 14 de 14 corridas), y la propia imagen sobresalía del margen derecho. Ahora la
    # anidada ocupa lo que la celda le deja (rótulo + valor = 322 pt) y la imagen lo suyo (168 pt, con 6 pt de aire).
    _ANCHO_DATOS, _ANCHO_IMAGEN = 322.0, 168.0
    mol_table = Table(mol_info_data, colWidths=[104, _ANCHO_DATOS - 104])
    mol_table.setStyle(TableStyle([
        ('VALIGN', (0,0), (-1,-1), 'TOP'),
        ('BOTTOMPADDING', (0,0), (-1,-1), 3),
        ('LEFTPADDING', (0,0), (-1,-1), 0),
        ('RIGHTPADDING', (0,0), (-1,-1), 4),
    ]))

    img = get_2d_image(mol.smiles, width=_ANCHO_IMAGEN - 8, height=_ANCHO_IMAGEN - 8)
    if img:
        layout_table = Table([[mol_table, img]], colWidths=[_ANCHO_DATOS, _ANCHO_IMAGEN])
        layout_table.setStyle(TableStyle([
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('LEFTPADDING', (0,0), (0,0), 0),
            ('RIGHTPADDING', (0,0), (0,0), 0),
            ('ALIGN', (1,0), (1,0), 'RIGHT'),
        ]))
        story.append(layout_table)
    else:
        story.append(mol_table)

    story.append(Spacer(1, 10))

    # DOCKING & INTERACTION SECTION
    story.append(Paragraph("Interacción Molecular y Docking (AutoDock Vina)", section_title_style))

    # affinity_kcal es la señal final serializada por el pipeline. Se presenta
    # separada de las poses Vina crudas para conservar procedencia y evitar
    # equiparar un score algorítmico con energía libre experimental.
    main_affinity = eval_result.affinity_kcal

    # Una sola definición de la LE para los dos documentos: la magnitud por átomo pesado, que es la que calcula el dossier.
    # Aquí se imprimía con el signo de Vina (−0,348) y el dossier decía 0,348 de la misma corrida (B2).
    from scoring.eficiencia import calcular as _calcular_eficiencia
    _eficiencia = _calcular_eficiencia(main_affinity, eval_result.heavy_atom_count)
    le = _eficiencia.ligand_efficiency_vina if _eficiencia is not None else None

    lle = None
    if main_affinity is not None and eval_result.log_p is not None:
        lle =(-main_affinity / KCAL_POR_UNIDAD_LOG) - eval_result.log_p

    pdb_upper = (mol.target.pdb_id.upper() if mol.target else "")
    top_pose = evidence_summary["top_pose_affinity"]
    pose_gap = evidence_summary["pose_gap"]
    dock_headers = ["Señal computacional", "Valor observado"]
    dock_data = [
        dock_headers,
        ["Afinidad reportada por el pipeline", f"{main_affinity:.2f} kcal/mol" if main_affinity is not None else "N/A"],
        ["Mejor pose Vina cruda", f"{top_pose:.2f} kcal/mol" if top_pose is not None else "N/A"],
        ["Separación entre poses 1 y 2", f"{pose_gap:.2f} kcal/mol" if pose_gap is not None else "N/A"],
        ["Poses serializadas", str(evidence_summary["pose_count"])],
        ["Eficiencia de Ligando (LE)", f"{le:.3f}" if le is not None else "N/A"],
        ["LLE aparente (proxy de Vina)", f"{lle:.3f}" if lle is not None else "N/A"],
    ]

    dock_table = Table(dock_data, colWidths=[245, 245], repeatRows=1)
    dock_table.setStyle(TableStyle([
        ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
        ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
        ('FONTNAME', (0,0), (-1,0), _NEGRITA),
        ('BACKGROUND', (0,1), (0,-1), colors.HexColor('#f8fafc')),
        ('FONTNAME', (0,1), (0,-1), _NEGRITA),
        ('PADDING', (0,0), (-1,-1), 4),
        ('ALIGN', (1,0), (-1,-1), 'CENTER')
    ]))
    story.append(dock_table)
    story.append(Paragraph(
        "La separación entre poses es una señal descriptiva no calibrada; no debe interpretarse como confianza estadística.",
        ParagraphStyle('PoseGapNote', parent=normal_style, fontSize=7.5, textColor=SLATE, spaceBefore=4),
    ))
    # B10: LE y LLE salen de la afinidad de Vina, no de una potencia medida; la LLE se define con pKi y aquí se deriva.
    story.append(Paragraph(
        translate_text("LE = |afinidad| / átomos pesados; LLE = |afinidad| / {k} − logP. Las dos parten de la afinidad de "
                       "Vina, no de una medida experimental.").replace("{k}", f"{KCAL_POR_UNIDAD_LOG}"),
        ParagraphStyle('EficienciaNote', parent=normal_style, fontSize=7.5, textColor=SLATE, spaceBefore=2),
    ))

    story.append(Spacer(1, 6))

    # ── Reproducibilidad del docking (parsing_source, vina_version, seed) ──
    # Estos campos vienen del pipeline real; la metodología hardcodeada abajo
    # se mantiene como contexto, pero la versión/semilla reales son la fuente.
    repro_rows = []
    if getattr(eval_result, "vina_version", None):
        repro_rows.append(["Versión del Motor de Docking", str(eval_result.vina_version)])
    if getattr(eval_result, "parsing_source", None):
        repro_rows.append(["Formato de Entrada", str(eval_result.parsing_source)])
    if getattr(eval_result, "vina_random_seed", None) is not None:
        repro_rows.append(["Semilla Estocástica", str(eval_result.vina_random_seed)])
    if repro_rows:
        repro_headers = ["Parámetro de Reproducibilidad", "Valor"]
        repro_data = [repro_headers] + [[r[0], r[1]] for r in repro_rows]
        repro_table = Table(repro_data, colWidths=[200, 290])
        repro_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, LINE),
            ('BACKGROUND', (0,0), (-1,0), HEAD_BG),
            ('FONTNAME', (0,0), (-1,0), _NEGRITA),
            ('BACKGROUND', (0,1), (0,-1), colors.HexColor('#f8fafc')),
            ('FONTNAME', (0,1), (0,-1), _NEGRITA),
            ('PADDING', (0,0), (-1,-1), 4),
            ('FONTSIZE', (0,0), (-1,-1), 8),
            ('ALIGN', (1,0), (-1,-1), 'CENTER')
        ]))
        story.append(repro_table)
        story.append(Spacer(1, 6))

    if eval_result.hotspots_hit:
        hotspots_str = ", ".join(eval_result.hotspots_hit)
        story.append(Paragraph(f"<b>Residuos Hotspots Impactados:</b> {hotspots_str}", normal_style))

    if eval_result.specificity_score is not None and eval_result.specificity_score < 40.0:
        # La afinidad y los contactos se reportan con el valor autoritativo
        # (affinity_kcal) para que la nota sea consistente con la tabla.
        aff_display = f"{eval_result.affinity_kcal:.2f}" if eval_result.affinity_kcal is not None else "N/A"
        spec_warning = (
            "<font color='#b91c1c'><b>Reserva de especificidad:</b> La señal normalizada quedó por debajo "
            "del umbral operativo del pipeline. Los contactos reportados no coinciden suficientemente con "
            "los hotspots de referencia del catálogo. Esta observación exige revisión del patrón de contactos; "
            f"no demuestra promiscuidad. La afinidad de referencia es {aff_display} kcal/mol.</font>"
        )
        story.append(Spacer(1, 4))
        story.append(Paragraph(spec_warning, normal_style))

    # La omisión de un archivo no equivale a una medida negativa de contactos.
    if not pose_sdf_content or not receptor_pdb_content:
        faltan = []
        if not pose_sdf_content:
            faltan.append(translate_text("pose SDF"))
        if not receptor_pdb_content:
            faltan.append(translate_text("estructura PDB del receptor"))
        story.append(Paragraph(
            translate_text("Mapa de contactos no evaluado: faltan " + ", ".join(faltan) + "."),
            normal_style,
        ))

    # Residue-Ligand Interactions Sub-Section
    todos_los_contactos = residuos_en_contacto(receptor_pdb_content, pose_sdf_content)
    contacts = todos_los_contactos[:10]
    if contacts:
        story.append(Spacer(1, 10))
        titulo_contactos = [
            Paragraph("<b>Mapeo de Contactos de Sitio Activo (Residuo-Ligando)</b>", normal_style),
            Spacer(1, 4),
        ]

        contact_rows = [["Residuo", "Tipo de Interacción", "Distancia"]]
        for c in contacts[:7]:  # Show top 7 in table to leave space
            contact_rows.append([c["residue"], c["type"], c["distance"]])

        contact_table = Table(contact_rows, colWidths=[150, 220, 120])
        contact_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
            ('FONTNAME', (0,0), (-1,0), _NEGRITA),
            ('FONTSIZE', (0,0), (-1,-1), 8),
            ('PADDING', (0,0), (-1,-1), 3)
        ]))

        # El diagrama va BAJO la tabla, centrado y a un tamaño en el que se lee (antes: 180 pt de ancho al lado de la tabla,
        # con rótulos de ~4 pt y sin la unidad). El título, la tabla, la figura y su leyenda no se separan (F2, F4).
        diag_img = generate_2d_interaction_diagram(mol.smiles, contacts, 310, 215,
                                                   pose_sdf=pose_sdf_content)
        # Caza 1, B05: el mapa se mide sobre el PDB del receptor del caso, no sobre el PDBQT que Vina acopló, y con una regla
        # geométrica sin ángulos. Se dice junto a la tabla para que la distancia y el tipo se lean con su condición.
        # Caza 1, A05: la tabla enseña los siete más cercanos; se dice de cuántos.
        cuantos = ""
        if len(todos_los_contactos) > 7:
            cuantos = translate_text(f"Se muestran los 7 residuos más cercanos al ligando de los {len(todos_los_contactos)} con contacto.") + " "
        nota_contactos = Paragraph(
            cuantos + translate_text(NOTA_DE_LOS_CONTACTOS),
            ParagraphStyle('NotaContactos', parent=normal_style, fontSize=7.5, leading=10, textColor=SLATE, spaceBefore=3),
        )
        if diag_img:
            diag_img.hAlign = 'CENTER'
            leyenda = Paragraph(
                LEYENDA_DEL_DIAGRAMA,
                ParagraphStyle('LeyendaFigura', parent=normal_style, fontSize=7.5, leading=10, textColor=SLATE,
                               alignment=1, spaceBefore=2),
            )
            story.append(KeepTogether([*titulo_contactos, contact_table, nota_contactos, Spacer(1, 6), diag_img, leyenda]))
        else:
            # Fallback: sólo la tabla (el diagrama no se pudo dibujar)
            story.append(KeepTogether([*titulo_contactos, contact_table, nota_contactos]))

    # ── ALERTAS CIENTÍFICAS DEL PIPELINE (scientific_warnings) ──────────
    #
    # LA SEVERIDAD LA DECLARA QUIEN EMITE EL AVISO. Aquí se deducía buscando
    # subcadenas, con una lista de positivos que incluía `"sin"`. Sobre los 184
    # avisos que emite hoy el backend, esa regla marcaba DIEZ como
    # «[POSITIVA]», en verde, dentro del documento que se firma y se comparte
    # como evidencia. Entre ellos:
    #
    #     «Vina no encontrado. Devolviendo estructura plegada sin docking.»
    #     «conformación N sin minimizar (MMFF no disponible)»
    #     «Estructura APO (sin ligando): se usó MolPocket para detectar el pocket»
    #     «N targets preparados sin PDB local (se omiten)»
    #
    # El primero es el peor que puede haber: el motor de acoplamiento no
    # estaba, el resultado no contiene acoplamiento ninguno, y el certificado
    # lo etiquetaba como hallazgo favorable.
    #
    # Ver `services/avisos.py`. Un aviso heredado —de una corrida anterior a la
    # severidad declarada— sale como «NOTA» sin color: no se sabe su severidad,
    # y adivinarla es exactamente lo que se está quitando.
    from services.avisos import Severidad, normalizar_avisos

    _ESTILO_POR_SEVERIDAD = {
        Severidad.CRITICA.value: (BAD, "CRÍTICA"),
        Severidad.PRECAUCION.value: (WARN, "PRECAUCIÓN"),
        Severidad.POSITIVA.value: (GOOD, "POSITIVA"),
        Severidad.INFO.value: (SLATE, "NOTA"),
        Severidad.HEREDADA.value: (SLATE, "NOTA"),
    }

    sci_warnings = normalizar_avisos(getattr(eval_result, "scientific_warnings", None))
    if sci_warnings:
        story.append(Spacer(1, 10))
        story.append(Paragraph("Alertas Científicas del Pipeline", section_title_style))
        for item in sci_warnings:
            color, badge = _ESTILO_POR_SEVERIDAD.get(item["severidad"], (SLATE, "NOTA"))
            badge = translate_text(badge)
            story.append(Paragraph(
                f"<font color='{color.hexval() if hasattr(color, 'hexval') else '#b91c1c'}'>"
                f"<b>[{badge}]</b></font> {translate_text(item['mensaje'])}",
                ParagraphStyle('SciWarning', parent=normal_style, fontSize=8, leading=11, spaceAfter=3)
            ))

    # ── PANEL DE SELECTIVIDAD (ANTI-TARGETS) ────────────────────────
    anti_results = getattr(eval_result, "anti_target_results", None) or []
    selectivity_ran = getattr(eval_result, "selectivity_ran", False)
    selectivity_delta_delta_g = getattr(eval_result, "selectivity_delta_delta_g", None)
    selectivity_verdict = getattr(eval_result, "selectivity_verdict", None)

    if selectivity_ran and anti_results:
        anti_section = [
            Spacer(1, 14),
            Paragraph("Panel computacional de anti-targets", section_title_style),
        ]

        if selectivity_delta_delta_g is not None:
            margen_color = (
                "#15803d" if selectivity_delta_delta_g >= ESCALA_DE_MARGEN[0][0]
                else "#b45309" if selectivity_delta_delta_g >= ESCALA_DE_MARGEN[1][0]
                else "#b91c1c"
            )
            # SCI-A-037: sin el factor de unión que se imprimía: convertir la diferencia de scores
            # en una razón de unión no está validado.
            anti_section.append(Paragraph(
                f"<b>Margen de score de Vina (ΔΔG de docking):</b> "
                f"<font color='{margen_color}'>{selectivity_delta_delta_g:.2f} kcal/mol</font>. "
                f"{selectivity_verdict or 'sin clasificación'}. "
                "Los scores de Vina entre receptores distintos no son energías libres "
                "experimentales directamente comparables, y esta diferencia no es una razón "
                "de afinidades medida.",
                normal_style,
            ))
        else:
            anti_section.append(Paragraph(
                "Margen computacional no evaluado: faltan afinidades comparables.",
                normal_style,
            ))

        # Anti-target results table
        anti_headers = ["Anti-target", "Afinidad (kcal/mol)", "Umbral operativo", "Lectura"]
        anti_data = [anti_headers]
        hay_sin_adjudicar = False
        for r in anti_results:
            aff = r.get("affinity")
            status = r.get("status", "ok")
            thresh = r.get("threshold", -7.0)
            # D-09: la que cruza el umbral con el sitio sin adjudicar en el panel lleva la marca de la nota al pie.
            marca = ""
            if status == "ok" and aff is not None and aff < thresh and r.get("sitio_adjudicado") is False:
                marca, hay_sin_adjudicar = " †", True

            if status == "ok" and aff is not None:
                aff_str = f"{aff:.2f}"
                thresh_str = f"{thresh:.1f}"
                state = "NO CRUZA UMBRAL" if aff >= thresh else "CRUZA UMBRAL"
                state_color = "#15803d" if aff >= thresh else "#b91c1c"
            elif status == "unpreparable":
                aff_str = "N/A"
                thresh_str = f"{thresh:.1f}"
                state = "PDB INVALIDO"
                state_color = "#b45309"
            elif status == "no_pdb":
                aff_str = "N/A"
                thresh_str = f"{thresh:.1f}"
                state = "SIN ESTRUCTURA"
                state_color = "#b45309"
            elif status == "timeout":
                aff_str = "N/A"
                thresh_str = f"{thresh:.1f}"
                state = "TIMEOUT"
                state_color = "#b45309"
            else:
                aff_str = "N/A"
                thresh_str = f"{thresh:.1f}"
                state = "FALLO"
                state_color = "#b91c1c"

            anti_data.append([
                f"{r.get('name', r.get('pdb_id', '?'))}{marca}",
                aff_str,
                thresh_str,
                Paragraph(f"<font color='{state_color}'><b>{state}</b></font>", normal_style),
            ])

        anti_table = Table(anti_data, colWidths=[180, 110, 100, 90])
        anti_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#1e293b')),
            ('TEXTCOLOR', (0,0), (-1,0), colors.HexColor('#f8fafc')),
            ('FONTNAME', (0,0), (-1,0), _NEGRITA),
            ('FONTSIZE', (0,0), (-1,-1), 7),
            ('PADDING', (0,0), (-1,-1), 4),
        ]))
        anti_section.append(anti_table)
        anti_section.append(Paragraph(
            "<i>Lectura relativa a un umbral del protocolo; no demuestra seguridad ni selectividad experimental.</i>",
            ParagraphStyle('AntiTargetEvidenceNote', parent=normal_style, fontSize=7.5, leading=9.5, textColor=SLATE),
        ))
        if hay_sin_adjudicar:
            anti_section.append(Paragraph(
                _NOTA_PDF_SITIO_NO_ADJUDICADO,
                ParagraphStyle('AntiTargetSitioNote', parent=normal_style, fontSize=7.5, leading=9.5,
                               textColor=SLATE),
            ))

        # Source note
        user_anti = [r for r in anti_results if r.get("category") == "Custom"]
        if user_anti:
            anti_section.append(Paragraph(
                f"<font color='#64748b' size='6'>* {len(user_anti)} anti-target(s) subido(s) por el usuario incluido(s) en este panel.</font>",
                normal_style
            ))
        story.append(KeepTogether(anti_section))

    elif selectivity_ran:
        story.append(Spacer(1, 14))
        story.append(Paragraph("Panel de Selectividad Farmacologica", section_title_style))
        story.append(Paragraph(
            "<i>El panel de selectividad se ejecuto pero no se encontraron resultados. "
            "Verifica que los anti-targets seleccionados tengan estructuras PDB validas.</i>",
            normal_style
        ))

    # Continuar en el espacio disponible; los saltos forzados producían páginas
    # casi vacías cuando la sección anterior era corta.

    # ADME & PHYSICOCHEMICAL. El dossier no mezcla la corrida con controles
    # internos sin procedencia serializada; una comparación solo debe aparecer
    # cuando el backend reciba y registre explícitamente ese control.
    story.append(Paragraph("Perfil Fisicoquímico (ADME)", section_title_style))

    adme_headers = ["Propiedad", "Valor calculado", "Regla de referencia"]

    adme_data = [
        adme_headers,
        ["Peso Molecular (MW)", f"{eval_result.molecular_weight:.2f} Da" if eval_result.molecular_weight is not None else "N/A", "≤ 500 Da (Lipinski)"],
        ["Coef. Partición (LogP)", f"{eval_result.log_p:.2f}" if eval_result.log_p is not None else "N/A", "≤ 5.0 (Lipinski)"],
        ["Área Sup. Polar (TPSA)", f"{eval_result.tpsa:.2f} Å²" if eval_result.tpsa is not None else "N/A", "≤ 140 Å² (Veber)"],
        ["Donadores H-Bond (HBD)", f"{eval_result.hbd}" if eval_result.hbd is not None else "N/A", "≤ 5 (Lipinski)"],
        ["Aceptores H-Bond (HBA)", f"{eval_result.hba}" if eval_result.hba is not None else "N/A", "≤ 10 (Lipinski)"],
        ["Enlaces Rotables", f"{eval_result.rotatable_bonds}" if eval_result.rotatable_bonds is not None else "N/A", "≤ 10 (Veber)"],
        ["Conteo de Anillos", f"{eval_result.ring_count}" if eval_result.ring_count is not None else "N/A", "—"]
    ]

    adme_table = Table(adme_data, colWidths=[190, 130, 170])
    adme_table.setStyle(TableStyle([
        ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
        ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
        ('FONTNAME', (0,0), (-1,0), _NEGRITA),
        ('BACKGROUND', (0,1), (0,-1), colors.HexColor('#f8fafc')),
        ('FONTNAME', (0,1), (0,-1), _NEGRITA),
        ('PADDING', (0,0), (-1,-1), 3),
        ('FONTSIZE', (0,0), (-1,-1), 8),
        ('ALIGN', (1,0), (-1,-1), 'CENTER')
    ]))
    story.append(adme_table)
    # B14: definición con la que se cuentan HBD y HBA (Lipinski original, `chem/properties.py::_calc_hbd/_calc_hba`).
    story.append(Paragraph(
        translate_text("HBD: número de hidrógenos unidos a N u O; HBA: número de átomos de N y O (definición original de Lipinski)."),
        ParagraphStyle('HbdHbaNote', parent=normal_style, fontSize=7.5, textColor=SLATE, spaceBefore=3),
    ))

    story.append(Spacer(1, 10))

    # ADMET-AI Pharmacokinetics Table
    admet_headers = [translate_text(label) for label in ("Propiedad modelada (ADMET-AI)", "Salida", "Alcance de la señal")]

    # 1. Solubility qualitative tier classification
    solubility_val = "N/A"
    if eval_result.blood_solubility_logs is not None:
        logs = eval_result.blood_solubility_logs
        if logs >= -4.0:
            solubility_val = f"{logs:.2f} logS (Soluble)"
        elif logs <= -6.0:
            solubility_val = f"{logs:.2f} logS (Poco soluble)"
        else:
            solubility_val = f"{logs:.2f} logS (Mod. soluble)"

    ppb_val = str(eval_result.blood_ppb_category) if eval_result.blood_ppb_category else "N/A"

    if eval_result.blood_hia_permeable is not None:
        hia_val = "Alta (HIA+)" if eval_result.blood_hia_permeable else "Baja (HIA-)"
        # Aclaración científica: HIA es UN componente del Score ADME, no el
        # score completo. Un ADME alto con HIA baja es posible cuando las otras
        # métricas (LogP, TPSA, solubilidad, PPB, BBB, reactividad) dominan la
        # agregación ponderada.
        hia_note = "Salida individual del modelo; se interpreta por separado de otros descriptores."
    else:
        hia_val = "N/A"
        # `hia_note` SOLO se asignaba en la rama de arriba. Con una molecula sin
        # HIA serializada -que es cualquiera cuyo ADMET no se ejecuto- este
        # `else` dejaba la variable sin ligar y la tabla reventaba con
        # `UnboundLocalError`: el certificado NO SE PODIA GENERAR.
        #
        # No estaba en los 19 defectos del doc 71 porque la evaluacion de la VM
        # tenia ADMET completo y nunca entro por aqui. Lo encontro la prueba que
        # genera el PDF de verdad, no una que inspecciona el codigo.
        hia_note = ("La corrida no serializo absorcion intestinal. No se evaluo: "
                    "eso no dice nada sobre la molecula.")

    # 2. BBB: preservar la salida binaria sin convertirla en veredicto clínico.
    requires_cns = bool(mol.target.requires_cns) if (mol.target and hasattr(mol.target, "requires_cns")) else False
    if eval_result.blood_bbb_permeable is not None:
        bbb_val = "Permeable (SNC+)" if eval_result.blood_bbb_permeable else "No permeable (SNC-)"
        bbb_context = "El target requiere acceso al SNC; la salida sigue siendo una predicción binaria." if requires_cns else "Predicción binaria; no determina exposición ni seguridad central."
    elif eval_result.blood_bbb_motivo:
        # Un veredicto nulo con motivo es una abstención registrada («no concluyente» por conflicto de PPB, o
        # sin predicción del modelo), no una salida que no se serializó: el informe pone el motivo que guardó la corrida.
        bbb_val = "No concluyente"
        bbb_context = str(eval_result.blood_bbb_motivo)
    else:
        bbb_val = "N/A"
        bbb_context = "Salida no serializada."

    cyp_warnings = []
    if eval_result.blood_systemic_reactivity:
        for alert in eval_result.blood_systemic_reactivity:
            if "CYP" in alert:
                cyp_warnings.append(alert.replace("Inhibidor ", "Inh ").replace("Sustrato ", "Sub "))
    cyp_val = ", ".join(cyp_warnings) if cyp_warnings else "Sin alertas CYP serializadas"

    tbl_cell_style = ParagraphStyle(
        'TblCell',
        parent=styles['Normal'],
        fontSize=8,
        leading=10,
        textColor=colors.HexColor('#1e293b')
    )
    tbl_cell_bold = ParagraphStyle(
        'TblCellBold',
        parent=tbl_cell_style,
        fontName=_NEGRITA
    )
    tbl_cell_center = ParagraphStyle(
        'TblCellCenter',
        parent=tbl_cell_style,
        alignment=1 # Center
    )

    admet_data = [
        [Paragraph(f"<b>{h}</b>", tbl_cell_bold) for h in admet_headers],
        [
            Paragraph(translate_text("Solubilidad Acuosa (LogS)"), tbl_cell_bold),
            Paragraph(solubility_val, tbl_cell_center),
            Paragraph("Estimación del modelo; no sustituye una medición de solubilidad.", tbl_cell_style)
        ],
        [
            Paragraph("Unión a Proteínas (PPB)", tbl_cell_bold),
            Paragraph(ppb_val, tbl_cell_center),
            Paragraph("Categoría predicha de unión a proteínas plasmáticas.", tbl_cell_style)
        ],
        [
            Paragraph("Absorción Intestinal (HIA)", tbl_cell_bold),
            Paragraph(hia_val, tbl_cell_center),
            Paragraph(hia_note, tbl_cell_style)
        ],
        [
            Paragraph("Barrera Hematoencefálica (BBB)", tbl_cell_bold),
            Paragraph(bbb_val, tbl_cell_center),
            Paragraph(bbb_context, tbl_cell_style)
        ],
        [
            Paragraph("Metabolismo CYP (P450)", tbl_cell_bold),
            Paragraph(cyp_val, tbl_cell_center),
            Paragraph("Solo resume alertas CYP presentes; ausencia de alertas no demuestra ausencia de interacción.", tbl_cell_style)
        ]
    ]

    admet_table = Table(admet_data, colWidths=[160, 140, 190])
    admet_table.setStyle(TableStyle([
        ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
        ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
        ('BACKGROUND', (0,1), (0,-1), colors.HexColor('#f8fafc')),
        ('PADDING', (0,0), (-1,-1), 4),
        ('VALIGN', (0,0), (-1,-1), 'MIDDLE')
    ]))
    story.append(CondPageBreak(110))  # la cabecera de la tabla no se queda sola al pie (B4)
    story.append(admet_table)

    story.append(Spacer(1, 10))

    # DESCRIPTORS, HEURISTIC RULES & FILTERS
    story.append(Paragraph("Descriptores, reglas y filtros heurísticos", section_title_style))

    # Analyze infractions dynamically from pre-calculated values
    infractions = []
    if eval_result.molecular_weight and eval_result.molecular_weight > 500:
        infractions.append(translate_text(f"MW alto ({eval_result.molecular_weight:.1f} Da)"))
    if eval_result.log_p and eval_result.log_p > 5.0:
        infractions.append(translate_text(f"LogP alto ({eval_result.log_p:.2f})"))
    if eval_result.hbd and eval_result.hbd > 5:
        infractions.append(translate_text(f"Exceso Donadores H-Bond ({eval_result.hbd})"))
    if eval_result.hba and eval_result.hba > 10:
        infractions.append(translate_text(f"Exceso Aceptores H-Bond ({eval_result.hba})"))
    if eval_result.tpsa and eval_result.tpsa > 140:
        infractions.append(translate_text(f"TPSA alta ({eval_result.tpsa:.1f} Å²)"))
    if eval_result.rotatable_bonds and eval_result.rotatable_bonds > 10:
        infractions.append(translate_text(f"Flexibilidad alta ({eval_result.rotatable_bonds} rot. bonds)"))

    infractions_str = ", ".join(infractions) if infractions else translate_text("No se registraron infracciones frente a estas reglas")

    reglas_v24 = getattr(eval_result, "muegge_violations", None) is not None
    veber_txt = "NO EVALUADO" if not reglas_v24 else ("CUMPLE" if eval_result.veber_pass else "NO CUMPLE")
    ghose_txt = "NO EVALUADO" if not reglas_v24 else ("CUMPLE" if getattr(eval_result, "ghose_pass", None) else "NO CUMPLE")
    muegge_txt = "NO EVALUADO" if not reglas_v24 else (
        f"CUMPLE ({getattr(eval_result, 'muegge_score', '?')}/9)"
        if getattr(eval_result, "muegge_pass", None) else "NO CUMPLE"
    )

    dl_data = [
        ["Regla de Lipinski (Ro5)", "CUMPLE" if eval_result.lipinski_pass else "NO CUMPLE",
         "QED (heurístico)", f"{eval_result.qed:.3f}" if eval_result.qed is not None else "N/A"],
        ["Regla de Veber", veber_txt,
         "Fsp3 (C sp3)", f"{eval_result.fsp3:.3f}" if getattr(eval_result, 'fsp3', None) is not None else "N/A"],
        ["Regla de Ghose", ghose_txt,
         "Regla de Egan", "CUMPLE" if getattr(eval_result, 'egan_pass', None) else "NO CUMPLE"],
        ["Regla de Muegge", muegge_txt,
         "SA (heurístico)", f"{eval_result.sa_score:.2f} / 10" if eval_result.sa_score is not None else "N/A"],
    ]

    dl_table = Table(dl_data, colWidths=[135, 95, 135, 125])
    dl_table.setStyle(TableStyle([
        ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
        ('BACKGROUND', (0,0), (0,-1), colors.HexColor('#f8fafc')),
        ('BACKGROUND', (2,0), (2,-1), colors.HexColor('#f8fafc')),
        ('FONTNAME', (0,0), (0,-1), _NEGRITA),
        ('FONTNAME', (2,0), (2,-1), _NEGRITA),
        ('PADDING', (0,0), (-1,-1), 4),
        ('FONTSIZE', (0,0), (-1,-1), 8)
    ]))
    story.append(dl_table)

    story.append(Spacer(1, 4))

    diagnostics_text = translate_text(
        f"<b>Lectura de las reglas:</b> {infractions_str}. Estas reglas describen propiedades; no califican por sí solas la idoneidad farmacológica."
    )
    if eval_result.qed is not None and eval_result.qed < 0.5:
        diagnostics_text += " <i>" + translate_text("QED quedó por debajo de 0.5; se conserva como descriptor heurístico, no como veredicto.") + "</i>"
    story.append(Paragraph(diagnostics_text, normal_style))

    if eval_result.sa_reasons:
        reasons = ", ".join(eval_result.sa_reasons)
        story.append(Paragraph(f"<b>Penalizaciones Sintéticas:</b> {reasons}", normal_style))

    # Real precalculated toxicology screening
    tox_alerts = eval_result.blood_systemic_reactivity or []
    is_pains = getattr(eval_result, "is_pains", None)
    pains_matches = getattr(eval_result, "pains_matches", []) or []

    if is_pains is None:
        story.append(Paragraph(
            (
                "<b>Filtros PAINS:</b> no fueron evaluados en esta corrida. "
                "La ausencia de evaluación no equivale a ausencia de alertas."
                if current_locale() != "en"
                else "<b>PAINS filters:</b> not evaluated in this run. "
                "Absence of evaluation does not mean absence of alerts."
            ),
            normal_style
        ))
    elif is_pains:
        if pains_matches:
            pains_names = ", ".join([m.get("name", "unknown") for m in pains_matches[:5]])
            pains_text = (
                f"<b><font color='#b91c1c'>ALERTA PAINS:</font></b> "
                f"Esta molecula contiene subestructuras PAINS ({len(pains_matches)} patrones: {pains_names}). "
                f"Los PAINS son falsos positivos frecuentes en ensayos biologicos. "
                f"Se recomienda validacion experimental exhaustiva."
            )
        elif current_locale() == "en":
            pains_text = (
                "<b><font color='#b91c1c'>PAINS ALERT:</font></b> "
                "The run flags the molecule as PAINS, without pattern details. "
                "PAINS often produce false positives in biological assays. "
                "Extensive experimental validation is recommended."
            )
        else:
            pains_text = (
                "<b><font color='#b91c1c'>ALERTA PAINS:</font></b> "
                "La corrida marca la molécula como PAINS, sin detalle de patrones. "
                "Los PAINS son falsos positivos frecuentes en ensayos biológicos. "
                "Se recomienda validación experimental exhaustiva."
            )
        story.append(Paragraph(pains_text, normal_style))
    else:
        story.append(Paragraph(
            "<b>Filtros PAINS:</b> no se detectaron subestructuras de la biblioteca usada. La ausencia de coincidencias no descarta otros mecanismos de interferencia.",
            normal_style
        ))

    if tox_alerts:
        tox_str = ", ".join(tox_alerts)
        story.append(Paragraph(
            (
                f"<b><font color='#b91c1c'>Alertas CYP (responsabilidad metabólica):</font></b> {tox_str}"
                if current_locale() != "en"
                else f"<b><font color='#b91c1c'>CYP alerts (metabolic liability):</font></b> {tox_str}"
            ),
            normal_style
        ))

    story.append(Spacer(1, 10))

    # Poses & Energy Profile section
    if eval_result.docking_poses:
        # Las poses son salidas Vina crudas. affinity_kcal se conserva como una
        # señal separada del pipeline para no mezclar escalas ni procedencias.
        pose_note = (
            "Nota: las afinidades por pose corresponden a la salida cruda de AutoDock Vina. "
            "La señal affinity_kcal puede diferir porque la serializa otra etapa del pipeline. "
            "Ninguna de las dos equivale por sí sola a una energía libre experimental."
        )
        pose_note = translate_text(pose_note)
        pose_note_paragraph = Paragraph(
            f"<font color='#64748b' size='7.5'><i>{pose_note}</i></font>",
            ParagraphStyle('PoseNote', parent=normal_style, spaceAfter=4)
        )
        poses_subset = eval_result.docking_poses[:5] # Top 5 poses
        pose_rows = [["Rank", "Afinidad (kcal/mol)", "RMSD lb", "RMSD ub"]]
        for p in poses_subset:
            pose_rows.append([f"Pose {p['rank']}", f"{p['affinity']:.2f}" if p.get('affinity') is not None else "N/A", f"{p['rmsd_lb']:.2f}" if p.get('rmsd_lb') is not None else "N/A", f"{p['rmsd_ub']:.2f}" if p.get('rmsd_ub') is not None else "N/A"])

        if len(eval_result.docking_poses) > len(poses_subset):
            pose_note += " " + translate_text(
                f"Se muestran las {len(poses_subset)} mejores poses de {len(eval_result.docking_poses)}.")
            pose_note_paragraph = Paragraph(
                f"<font color='#64748b' size='7.5'><i>{pose_note}</i></font>",
                ParagraphStyle('PoseNote', parent=normal_style, spaceAfter=4)
            )
        pose_table = Table(pose_rows, colWidths=[110, 140, 120, 120]) # Width exactly 490
        pose_table.setStyle(TableStyle([
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
            ('FONTNAME', (0,0), (-1,0), _NEGRITA),
            ('PADDING', (0,0), (-1,-1), 4)
        ]))
        # La figura va con su título y su tabla: abrir una página con la gráfica sola, sin el título que la explica, era F4.
        ep_plot = generate_energy_profile_plot(eval_result.docking_poses, 6.8*inch, 2.5*inch)
        story.append(KeepTogether([
            Paragraph("Perfiles de Energía por Pose", section_title_style),
            pose_note_paragraph,
            pose_table,
            *([Spacer(1, 8), ep_plot] if ep_plot else []),
        ]))

    # ReportLab decide el salto según el contenido para mantener un dossier compacto.

    # EXPLAINABLE AI (XAI) SECTION
    has_xai = bool(eval_result.shap_values)
    if has_xai:
        titulo_xai = Paragraph("Explicabilidad Científica e IA de Caja Transparente", section_title_style)

        # Translation dict for internal feature names to friendly Spanish scientific terms
        feature_translation = {
            "molecular_weight": "Peso Molecular (MW)",
            "log_p": "Lipofilicidad (LogP)",
            "tpsa": "Área Superficial Polar (TPSA)",
            "hbd": "Donadores de H-Bond",
            "hba": "Aceptores de H-Bond",
            "rotatable_bonds": "Enlaces Rotables",
            "heavy_atom_count": "Conteo de Átomos Pesados",
            "ring_count": "Conteo de Anillos",
            "qed": "Drug-likeness (QED)",
            "sa_score": "Accesibilidad Sintética (SA)",
            "lipinski_pass": "Regla de Lipinski"
        }

        if eval_result.shap_values:
            shap_img = generate_shap_image(eval_result.shap_values, 6.8*inch, 2.8*inch)
            if shap_img:
                shap_output = getattr(eval_result, "shap_output", None)
                shap_model_id = getattr(eval_result, "shap_model_id", None)
                if shap_output == "delta_pKi" and shap_model_id:
                    heading = "SHAP del regresor Model A (residuo de pKi sobre Vina)"
                    provenance = f"SHA-256 del modelo: {shap_model_id}."
                elif shap_output == "pKi" and shap_model_id:
                    heading = "SHAP del regresor Model A (pKi)"
                    provenance = f"SHA-256 del modelo: {shap_model_id}."
                else:
                    heading = "SHAP histórico: modelo/objetivo no sellados"
                    provenance = "No se puede atribuir esta explicación a un modelo exacto."
                story.append(KeepTogether([
                    titulo_xai,
                    Paragraph(heading, xai_header_style),
                    Paragraph(
                        translate_text(provenance) + " " + translate_text(
                            "Estas contribuciones no explican el total_score "
                            "ni la probabilidad del clasificador que entra al ranking."),
                        normal_style,
                    ),
                    shap_img,
                ]))
                story.append(Spacer(1, 4))

                # Tabular breakdown of the top SHAP values for the scientist
                shap_rows = [["Descriptor", "Contribución (SHAP)", "Dirección en la salida"]]
                sorted_shap = sorted(eval_result.shap_values.items(), key=lambda x: abs(x[1]), reverse=True)[:5]
                for feat, val in sorted_shap:
                    friendly_name = feature_translation.get(feat, feat.replace("_", " ").title())
                    sign = "+" if val > 0 else ""
                    impact_text = "Contribución negativa a la salida" if val < 0 else "Contribución positiva a la salida"
                    shap_rows.append([friendly_name, f"{sign}{val:.4f}", impact_text])

                shap_table = Table(shap_rows, colWidths=[150, 110, 230])
                shap_table.setStyle(TableStyle([
                    ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
                    ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
                    ('FONTNAME', (0,0), (-1,0), _NEGRITA),
                    ('FONTSIZE', (0,0), (-1,-1), 8),
                    ('PADDING', (0,0), (-1,-1), 3)
                ]))
                story.append(KeepTogether([shap_table]))
                story.append(Spacer(1, 10))
            else:
                story.append(titulo_xai)  # sin figura el título se imprime igual
        else:
            story.append(titulo_xai)

    # Appendix only: preserve legacy outputs for traceability without placing
    # them in the scientific narrative or decision surface.
    story.append(Paragraph("Apéndice técnico: salidas heredadas", section_title_style))
    story.append(Paragraph(
        "Esta tabla existe únicamente para compatibilidad y auditoría de registros anteriores. Sus escalas no son comparables entre sí y no alimentan la conclusión operativa de este informe.",
        ParagraphStyle('LegacyAppendixIntro', parent=normal_style, fontSize=8, textColor=SLATE, spaceAfter=5),
    ))
    signal_rows = []
    signal_fields = (
        ("Índice compuesto heredado", eval_result.total_score, " (escala histórica 0-100)"),
        ("Afinidad normalizada heredada", eval_result.affinity_score, " (escala histórica 0-100)"),
        ("Índice ADME heredado", eval_result.adme_score, " (escala histórica 0-100)"),
        # B12: es QED×100, como lo llama el dossier; antes «de reglas» y no mide ninguna regla.
        ("Índice de similitud a fármaco heredado", eval_result.druglikeness_score, " (escala histórica 0-100)"),
        ("Índice MPO heredado", eval_result.blood_viability_score, " (escala histórica 0-100)"),
        ("Salida GNN geométrica", eval_result.gnn_score, " (Demostración · peso 0)"),
        ("Salida CL-GNN", eval_result.clgnn_score, " (Demostración)"),
        ("Salida XGBoost", eval_result.xgb_score, " (Demostración)"),
        ("Salida cuántica", eval_result.quantum_score, ""),
    )
    for label, value, suffix in signal_fields:
        if value is not None:
            signal_rows.append([label, f"{value:.3f}{translate_text(suffix)}"])
    if eval_result.target_family:
        signal_rows.append(["Familia estructural", eval_result.target_family.upper()])
    if signal_rows:
        signal_header = translate_text("Señal / Valor serializado").split(" / ")
        signal_table = Table([signal_header] + signal_rows, colWidths=[245, 245], repeatRows=1)
        signal_table.setStyle(TableStyle([
            ('GRID', (0, 0), (-1, -1), 0.5, LINE),
            ('BACKGROUND', (0, 0), (-1, 0), HEAD_BG),
            ('FONTNAME', (0, 0), (-1, 0), _NEGRITA),
            ('PADDING', (0, 0), (-1, -1), 4),
            ('ALIGN', (1, 1), (1, -1), 'CENTER'),
        ]))
        story.append(signal_table)
    story.append(Paragraph(
        "Ninguna de estas salidas es una probabilidad de unión, eficacia, seguridad o éxito experimental. Para decidir el siguiente paso debe usarse la matriz de evidencia y sus flags de abstención.",
        ParagraphStyle('ScoringTrans', parent=normal_style, fontSize=8, textColor=SLATE, spaceBefore=5),
    ))
    story.append(Spacer(1, 4))

    # Pesos y factores que el pipeline serializó en esta corrida.
    weights_parts = []
    if getattr(eval_result, "stacking_vina_weight", None) is not None:
        weights_parts.append(f"Vina {eval_result.stacking_vina_weight:.2f}")
    if getattr(eval_result, "stacking_xgb_weight", None) is not None:
        weights_parts.append(f"XGBoost {eval_result.stacking_xgb_weight:.2f}")
    # El peso de CL-GNN es `stacking_clgnn_weight`. Hasta v17 este PDF imprimia
    # aqui `stacking_gnn_weight` -la GNN legacy- bajo la etiqueta «CL-GNN»:
    # atribuia la influencia al modelo equivocado dentro del documento que un
    # tercero lee como evidencia.
    if getattr(eval_result, "stacking_clgnn_weight", None) is not None:
        weights_parts.append(f"CL-GNN {eval_result.stacking_clgnn_weight:.2f}")
    if getattr(eval_result, "stacking_gnn_weight", None):
        weights_parts.append(f"GNN legacy {eval_result.stacking_gnn_weight:.2f}")
    if weights_parts:
        story.append(Paragraph(
            translate_text(
                f"<b>Pesos de combinación registrados (familia {eval_result.target_family.upper() if eval_result.target_family else 'N/A'}):</b> "
                + " / ".join(weights_parts)
            ),
            ParagraphStyle('StackWeights', parent=normal_style, fontSize=8, textColor=SLATE)
        ))

    factor_parts = []
    if getattr(eval_result, "affinity_multiplier", None) is not None:
        factor_parts.append(f"{translate_text('Afinidad')} ×{eval_result.affinity_multiplier:.2f}")
    if getattr(eval_result, "specificity_multiplier", None) is not None:
        factor_parts.append(f"{translate_text('Especificidad')} ×{eval_result.specificity_multiplier:.2f}")
    if factor_parts:
        story.append(Paragraph(
            translate_text("<b>Factores correctivos registrados:</b> " + " / ".join(factor_parts)),
            ParagraphStyle('ScoreFactors', parent=normal_style, fontSize=8, textColor=SLATE)
        ))
    story.append(Spacer(1, 10))

    # BLOCKCHAIN - Conditional rendering
    if eval_result.blockchain_tx_id:
        story.append(Paragraph("Integridad y registro temporal (Solana)", section_title_style))
        tx_id = eval_result.blockchain_tx_id
        link = f"https://explorer.solana.com/tx/{tx_id}?cluster=devnet"

        bc_data = [
            [Paragraph("<b>Firma de Transacción:</b>", normal_style), Paragraph(tx_id, mono_style)],
        ]
        # Auditoría §4.3.5: blockchain_hash nunca se escribe en producción; omitir
        # la fila si está vacía en lugar de imprimir un engañoso «Hash del Registro: N/A».
        bc_hash = getattr(eval_result, "blockchain_hash", None)
        if bc_hash:
            bc_data.append([Paragraph("<b>Hash del Registro:</b>", normal_style), Paragraph(str(bc_hash), mono_style)])
        bc_data.append(
            [Paragraph("<b>Enlace de Verificación:</b>", normal_style), Paragraph(f'<a href="{link}" color="blue">{link}</a>', mono_style)]
        )

        bc_table = Table(bc_data, colWidths=[120, 370])
        bc_table.setStyle(TableStyle([
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('BOTTOMPADDING', (0,0), (-1,-1), 4),
        ]))
        story.append(bc_table)
    else:
        story.append(Paragraph("Integridad y registro temporal (Solana)", section_title_style))
        story.append(Paragraph("<i>La huella de este informe todavía no está registrada en Solana. El registro acredita integridad y fecha, no descubrimiento ni validez científica.</i>", normal_style))

    # OBSERVED METHODOLOGY - only facts serialized by this run.
    story.append(Spacer(1, 10))
    story.append(Paragraph("Metodología observada y procedencia", section_title_style))

    methodology_style = ParagraphStyle(
        'MethodologyText',
        parent=styles['Normal'],
        fontSize=7,
        leading=9.5,
        textColor=colors.HexColor('#475569'),
        alignment=4 # Justified
    )

    cofactor_note = _nota_de_cofactores(eval_result, mol)
    engine_for_report = model_context["engine"] or translate_text("no informado")
    model_for_report = model_context["model"] or translate_text("no informado")
    methodology_text = (
        f"<b>Sistema de entrada:</b> receptor {pdb_upper or 'N/A'}, estado de preparación "
        f"{({'listo': 'ready', 'revisar': 'review', 'sin_datos': 'no data'}.get(evidence_summary['target_readiness'], evidence_summary['target_readiness'].replace('_', ' ')) if current_locale() == 'en' else evidence_summary['target_readiness'].replace('_', ' '))}, cofactores: {cofactor_note}. "
        "El informe no atribuye protonación, eliminación de aguas, minimización ni estados de carga cuando esas operaciones no fueron serializadas por la corrida.<br/>"
        f"<b>Exploración de poses:</b> el resultado registra {evidence_summary['pose_count']} poses, "
        f"motor {eval_result.vina_version or 'no informado'}, semilla "
        f"{eval_result.vina_random_seed if eval_result.vina_random_seed is not None else 'no informada'} y parser "
        f"{eval_result.parsing_source or 'no informado'}. Las afinidades son señales de la función de scoring y ranking; no son medidas experimentales de energía libre.<br/>"
        f"<b>Modelos derivados:</b> motor {engine_for_report}, modelo "
        f"{model_for_report}, {translate_text(domain_label)}. "
        "Cada salida se reporta por separado; el informe no convierte el índice compuesto heredado en una conclusión científica.<br/>"
        + _frase_de_validez_fisica_en_metodologia(evidence_summary)
    )
    story.append(Paragraph(translate_text(methodology_text), methodology_style))
    story.append(Spacer(1, 8))

    # TECHNICAL TRACE - no hard-coded versions.
    story.append(Paragraph("Trazas técnicas registradas", xai_header_style))

    tech_style = ParagraphStyle(
        'TechText',
        parent=styles['Normal'],
        fontSize=6.5,
        leading=8.5,
        textColor=colors.HexColor('#64748b')
    )

    tech_info = (
        f"- <b>Motor de docking:</b> {eval_result.vina_version or 'no informado'}<br/>"
        f"- <b>Semilla:</b> {eval_result.vina_random_seed if eval_result.vina_random_seed is not None else 'no informada'}<br/>"
        f"- <b>Parser de poses:</b> {eval_result.parsing_source or 'no informado'}<br/>"
        f"- <b>Motor/modelo derivado:</b> {model_label}<br/>"
        f"- <b>Dominio de aplicabilidad:</b> {translate_text(domain_label)}<br/>"
        f"- <b>Fallback:</b> {model_context['fallback_reason'] or 'no registrado'}"
    )
    tech_info = tech_info.replace(
        str(model_context['fallback_reason'] or 'no registrado'),
        translate_text(str(model_context['fallback_reason'] or 'no registrado')),
    )
    story.append(Paragraph(translate_text(tech_info), tech_style))

    # ── Scientific Caveats / Limitaciones ───────────────────────────
    caveat_title = Paragraph(
        "Limitaciones Cientificas del Analisis Computacional",
        ParagraphStyle('CaveatTitle', parent=section_title_style, fontSize=9, textColor=colors.HexColor('#64748b'))
    )

    selectivity_note = (
        f"· <b>Selectividad:</b> Se evaluo la selectividad frente a {len(anti_results)} anti-targets "
        f"(margen ΔΔG: {selectivity_delta_delta_g:.2f} kcal/mol). Los scores de Vina entre receptores distintos "
        "no son energias libres experimentales comparables. La selectividad in vivo puede diferir debido a "
        "metabolitos activos, union a proteinas plasmaticas y efectos de dosis."
        if selectivity_ran and anti_results and selectivity_delta_delta_g is not None else
        "· <b>Selectividad:</b> El margen frente a anti-targets no se pudo evaluar. Los scores de Vina entre receptores distintos "
        "no son energias libres experimentales comparables. La selectividad in vivo puede diferir debido a "
        "metabolitos activos, union a proteinas plasmaticas y efectos de dosis."
    )
    caveats = "<br/><br/>".join(translate_text(bloque) for bloque in (
        "· <b>Naturaleza computacional:</b> Todas las predicciones presentadas en este documento provienen de modelos computacionales (AutoDock Vina, XGBoost, RDKit). NO constituyen evidencia experimental y DEBEN ser validadas mediante ensayos in vitro e in vivo.",
        "· <b>Alcance del docking:</b> Las afinidades son valores de una funcion de scoring y sirven para ranking dentro de un protocolo. No constituyen mediciones de energia libre. Las poses son hipotesis estructurales y no representan la flexibilidad completa del receptor ni el solvente explicito.",
        "· <b>Limitaciones ADMET:</b> Las predicciones de toxicidad y farmacocinetica provienen de modelos QSAR entrenados en datos historicos. Pueden no generalizar a quimiotipos novedosos. Los falsos negativos en cardiotoxicidad (hERG) y hepatotoxicidad son posibles.",
        "· <b>PAINS y falsos positivos:</b> Los filtros PAINS cubren ~480 subestructuras conocidas pero no son exhaustivos. Pueden existir otros mecanismos de interferencia en ensayos no cubiertos por estos filtros.",
        selectivity_note,
        "· <b>Sintesis:</b> El SA Score es una estimacion heuristica de la dificultad sintetica. No reemplaza el analisis de un quimico medicinal experimentado ni un estudio de retrosintesis completo.",
        "· <b>Reproducibilidad:</b> Este informe registra version del motor, semilla y parser, y los elementos de reconstruccion (caja de búsqueda efectiva, hashes de receptor, entradas y salidas, preparacion del ligando) cuando la corrida los midio. Los campos ausentes quedan marcados y deben completarse antes de comparar corridas. Que un tercero reconstruya la corrida con estos datos no esta demostrado.",
        _nota_de_validez_fisica(evidence_summary).replace("<br/><br/>", ""),
        "<b>Este reporte es una herramienta de apoyo a la investigacion. Las decisiones sobre desarrollo de farmacos deben basarse en evidencia experimental y criterio cientifico profesional.</b>",
    ))

    caveat_style = ParagraphStyle(
        'Caveats',
        fontName=_REGULAR,
        fontSize=6.5,
        textColor=colors.HexColor('#64748b'),
        leading=9,
        leftIndent=6,
        rightIndent=6,
    )
    footer_text = "<font color='#64748b' size='7'><i>Generado localmente por MolDesign. Uso no comercial bajo PolyForm Noncommercial 1.0.0; uso comercial sujeto a licencia separada.<br/>Código y plataforma: https://github.com/srcacahuate619/moldesign-app</i></font>"
    story.append(KeepTogether([
        Spacer(1, 12),
        caveat_title,
        Spacer(1, 4),
        Paragraph(caveats, caveat_style),
        Spacer(1, 10),
        Paragraph(footer_text, ParagraphStyle('Footer', fontName=_REGULAR, alignment=1)),
    ]))

    # Set canvas properties for NumberedCanvas before build
    def on_first_page(canvas_obj, doc_obj):
        pass # placeholder if needed

    doc.target_info = f"{mol.target.pdb_id.upper() if mol.target else 'N/A'} ({target_name})"
    doc.affinity_info = f"{eval_result.affinity_kcal:.2f} kcal/mol" if eval_result.affinity_kcal is not None else "N/A"
    doc.score_info = f"{'Status' if current_locale() == 'en' else 'Estado'}: {translate_text(evidence_summary['label'])}"

    # Feed custom canvas info during build
    def canvas_maker(*args, **kwargs):
        c = NumberedCanvas(*args, **kwargs)
        c.target_info = doc.target_info
        c.affinity_info = doc.affinity_info
        c.score_info = doc.score_info
        return c

    doc.build(story, canvasmaker=canvas_maker)
    buf.seek(0)
    return buf
