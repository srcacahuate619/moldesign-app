"""Hardened v2 Spanish Chemical ASR Normalizer for MolDesign (100% offline, auditable, <2 ms at 5,000+ terms).

Key architectural upgrades over v1 (driven by 1,000-term blind scaling diagnostics):
  1. Pipeline order: Exact Protection -> Exact Phonetic O(1) -> Context-Guarded Acronyms ->
     Compositional IUPAC Morphology (BEFORE fuzzy lexicon, eliminating IUPAC-to-drug regressions) ->
     Ambiguity-Safe Fuzzy Lexicon.
  2. MolDesign Abstention Contract: fuzzy matches require BOTH high phonetic similarity AND a clear
     winner margin over the 2nd-best glossary candidate (`sim1 - sim2 >= 0.04`). Ambiguous collisions
     NEVER silently swap one drug for another — they abstain and emit top-3 suggestions for UI confirmation.
  3. Dynamic Session Context (`active_terms`): terms from the user's open MolDesign case receive a
     controlled disambiguation boost (+0.08) to break ties cleanly.
  4. Fast Pre-Filter Indexing: `(first2, last2)` + phonetic 3-gram inverted index scales to 5,000+
     glossary entries in ~1 ms/sentence.
  5. Spanish Speech Boundary Handling: peels fused `"eligando<drug>"`, `"de<word>"`, `"<drug>antes/al/a"`,
     and high-confidence 3-token splits (`"clor de acepoxido"`, `"si la estatina"`), while blocking
     common Spanish verbs/gerunds (`ordena`, `ligándose`, etc.).
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import unicodedata


def fold(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", text.lower())
        if unicodedata.category(c) != "Mn"
    )


def es_phonetic(word: str) -> str:
    """Spanish (LatAm + Spain) phonetic key for chemical/pharma matching."""
    s = fold(word)
    s = re.sub(r"[^a-z0-9]", "", s)
    if not s:
        return ""
    s = s.replace("ch", "CH")
    s = s.replace("h", "")
    s = s.replace("CH", "ch")
    s = s.replace("v", "b")
    s = re.sub(r"n([bp])", r"m\1", s)
    s = s.replace("z", "s")
    s = re.sub(r"c([ei])", r"s\1", s)
    s = s.replace("qu", "k")
    s = re.sub(r"c([^h]|$)", r"k\1", s)
    s = re.sub(r"g([ei])", r"j\1", s)
    s = re.sub(r"gu([aeo])", r"u\1", s)
    s = s.replace("w", "u")
    s = s.replace("ll", "y")
    s = s.replace("y", "i")
    s = s.replace("x", "ks")
    s = s.replace("ph", "f")
    # Final voiced/unvoiced stops often confusable in foreign drug suffixes (-nib/-nit/-nid, -ant/-and, -xib/-xyp)
    s = re.sub(r"[pdt]$", "b", s)
    # Collapse consecutive identical letters (ciclooxigenasa -> sikloksijenasa)
    s = re.sub(r"(.)\1+", r"\1", s)
    return s


def es_vowel_soft(phon: str) -> str:
    """Collapse Spanish unstressed vowel confusions (o<->u, e<->i) common in live mic ASR."""
    return phon.replace("u", "o").replace("i", "e")


def es_consonants(phon: str) -> str:
    """Extract Spanish phonetic consonant skeleton (e.g. 'salbutamol' & 'salvotamuel' -> 'slbtml')."""
    return re.sub(r"[aeiou]", "", phon)


def _spanish_chem_sim(obs_k: str, target_k: str) -> float:
    """Weighted phonetic similarity robust to Spanish unstressed o/u & e/i flips while strict on consonants."""
    raw_sim = SequenceMatcher(None, obs_k, target_k).ratio()
    c_obs, c_tgt = es_consonants(obs_k), es_consonants(target_k)
    if len(c_tgt) >= 4 and len(c_obs) >= 4:
        c_sim = SequenceMatcher(None, c_obs, c_tgt).ratio()
        if c_sim >= 0.90:
            soft_sim = SequenceMatcher(None, es_vowel_soft(obs_k), es_vowel_soft(target_k)).ratio()
            # Blend phonetic + vowel-soft only when the consonant skeleton is virtually identical!
            blended = 0.55 * raw_sim + 0.45 * soft_sim
            if c_obs == c_tgt and soft_sim >= 0.92:
                blended = max(blended, 0.91)
            return max(raw_sim, blended)
    return raw_sim


def _is_joinable_separator(sep: str) -> bool:
    """Allow bridging plain whitespace OR single commas inserted by streaming ASR (e.g. 'Ácido, acetil, salicílico').
    Never bridge across sentence boundaries (., !, ?, ;, newlines)."""
    return bool(re.fullmatch(r"[ \t]*,?[ \t]*", sep))


def _trigrams(s: str) -> set[str]:
    if len(s) < 3:
        return {s} if s else set()
    return {s[i : i + 3] for i in range(len(s) - 2)}


FUNCTION_WORDS = {
    "el", "la", "los", "las", "un", "una", "de", "del", "al", "a", "en",
    "con", "por", "para", "y", "o", "u", "que", "sin", "ph", "es", "su",
    "mi", "me", "lo", "si", "desde",
}

# Spanish nouns that grammatically require "de" before a compound name (for `de + d...` haplology)
NEEDS_DE_BEFORE = {
    "estructura", "afinidad", "hidrogeno", "propiedades", "protonacion",
    "reactividad", "enzima", "estado", "estados", "fragmento", "serie",
    "analogos", "lote", "expediente", "pose", "poses", "principal",
    "solubilidad", "toxicidad", "perfil", "actividad", "sintesis",
}

# Controlled leading function words allowed to bridge into a split drug ONLY when head-matched phonetically
PREFIX_HEAD_GUARD: dict[str, tuple[str, ...]] = {
    "y": ("i",),
    "lo": ("lo", "lu"),
    "la": ("la", "lo"),
    "las": ("las", "la"),
    "de": ("d",),
    "desde": ("des", "de"),
    "a": ("a",),
    "su": ("su", "so"),
    "mi": ("mi", "me"),
    "me": ("me", "mi"),
    "un": ("un", "um"),
    "para": ("para", "pra"),
    "si": ("si", "se"),
    "el": ("el", "al"),
    "en": ("en",),
    "sin": ("sin", "sim", "sen"),
    "que": ("ke", "ki"),
    "los": ("los", "lo"),
    "con": ("kon", "kom"),
    "por": ("por",),
}

# Broad everyday Spanish words & MolChat command verbs that must NEVER be solo-replaced by a drug
COMMON_ES_BLOCKLIST = {
    # Function / determiners / connectors
    "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "en",
    "con", "sin", "por", "para", "sobre", "entre", "hasta", "desde", "ante", "bajo",
    "que", "como", "cuando", "donde", "quien", "cual", "porque", "pero", "sino",
    "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas", "todo", "toda",
    "todos", "todas", "muy", "mas", "menos", "poco", "mucho", "bien", "mal", "si",
    "no", "ya", "aun", "solo", "solamente", "tambien", "ademas", "antes", "despues",
    "durante", "frente", "contra", "hacia", "tras", "segun", "debajo", "encima",
    # Common Spanish verbs & imperatives used in MolChat and everyday speech
    "abre", "abrir", "agrega", "agregar", "anade", "anadir", "analiza", "analizar",
    "anota", "anotar", "apaga", "aplica", "aplicar", "busca", "buscar", "calcula",
    "calcular", "cambia", "cambiar", "carga", "cargar", "cierra", "compara", "comparar",
    "comprueba", "comprobar", "configura", "configurar", "conserva", "consulta",
    "consultar", "copia", "copiar", "corre", "correr", "cumple", "cumplir", "dame",
    "deja", "dejar", "descarta", "descartar", "detecta", "documenta", "documentar",
    "edita", "editar", "ejecuta", "ejecutar", "empezar", "encontro", "entrar",
    "espera", "estoy", "evalua", "evaluar", "explica", "explora", "exporta", "exportar",
    "filtra", "filtrar", "funciona", "genera", "generar", "guarda", "guardar", "habla",
    "hable", "hacer", "incluye", "incluir", "indica", "indicar", "inspecciona",
    "lanza", "lanzar", "limpia", "manten", "mantener", "marca", "marcar", "mide",
    "medir", "muestra", "muestrame", "necesito", "ordena", "ordenar", "ordene",
    "pega", "pegar", "prefiero", "prepara", "preparar", "presenta", "priorizar",
    "probar", "provienen", "quiero", "recuerda", "reduce", "registra", "reporta",
    "reproduce", "resalta", "revisa", "revisar", "salir", "sali", "selecciona",
    "sugiere", "supera", "sustituye", "tenemos", "tengo", "terminar", "tiene",
    "tienen", "usando", "valida", "validar", "vamos", "verifica", "verificar",
    # Common Spanish nouns & adjectives (everyday + scientific non-drug terms)
    "activo", "activa", "agua", "aire", "alerta", "alertas", "alfa", "altura",
    "amigo", "amigos", "analisis", "anillo", "archivo", "area", "audifonos",
    "avenida", "ayer", "azul", "barco", "bateria", "beta", "biblioteca", "blanco",
    "blanca", "bloqueo", "bolsillo", "buena", "bueno", "cadena", "cafe", "caja",
    "cajas", "caliente", "cambio", "camisa", "canal", "candidato", "candidatos",
    "carpeta", "casa", "caso", "catalogo", "cavidad", "cena", "centro", "clara",
    "claro", "clase", "cocina", "codigo", "cola", "color", "compacto", "complejo",
    "compuesto", "compuestos", "condiciones", "contrato", "control", "correo",
    "corrida", "corto", "corta", "cuarto", "cuenta", "curvas", "datos", "deposito",
    "descendente", "diciembre", "diferencia", "distancia", "documento", "documentos",
    "dominio", "editor", "efecto", "ejemplo", "ejemplos", "enlace", "enlaces",
    "ensayo", "entrada", "equipo", "error", "errores", "escritorio", "esquina", "estado",
    "estados", "estandar", "estimada", "estimado", "estructura", "estudio",
    "evaluacion", "expediente", "experimental", "factor", "familia", "farmaco",
    "fecha", "filtro", "final", "fisiologico", "formato", "fragmento", "fresco",
    "frio", "fuego", "fuerte", "gamma", "gato", "general", "geometrica", "grande",
    "grupo", "guardar", "historial", "hombro", "hora", "horas", "humana", "humano",
    "indice", "informe", "inicial", "interacciones", "invierno", "jardin", "junta",
    "lado", "largo", "larga", "lateral", "leche", "lentes", "ligando", "ligandos",
    "limite", "limpia", "lista", "llaves", "lluvia", "local", "lote", "luces",
    "lunes", "madera", "maleta", "manana", "mapa", "masa", "mecanico", "mejor",
    "mejores", "mensaje", "mercado", "mesa", "metal", "metalico", "metrica",
    "microfono", "minuto", "minutos", "modelo", "mol", "molecula", "moleculas",
    "molecular", "moleculares", "molino", "montanas", "mueble", "museo", "musica",
    "mutado", "negros", "nivel", "niveles", "noche", "nombre", "norte", "noventa",
    "nucleo", "nueve", "nueva", "nuevo", "numero", "ocho", "oficina", "orden",
    "padre", "pagina", "paisaje", "panel", "pantalla", "paquete", "paraguas",
    "parametro", "parametros", "pared", "parque", "parte", "partido", "paso",
    "pasta", "patio", "pelicula", "perfil", "perro", "peso", "personas", "piscina",
    "planta", "plantas", "plaza", "polar", "pose", "poses", "potencia", "precio",
    "predicciones", "preparacion", "presentacion", "primera", "primero", "primo",
    "principal", "principales", "problema", "profundo", "propiedad", "propiedades",
    "proteina", "proteinas", "protocolo", "prueba", "publica", "pueblo", "puente",
    "puentes", "puerta", "puerto", "quince", "radio", "rapida", "rapido", "receptor",
    "receptores", "receta", "referencia", "regla", "reglas", "reloj", "reproducible",
    "residuo", "residuos", "restaurante", "resultado", "resultados", "reunion",
    "riesgo", "ruta", "sabado", "sala", "salsa", "salud", "seguridad", "seis",
    "semana", "senal", "senales", "sencilla", "sencillos", "serie", "siete",
    "silencio", "silla", "similitud", "sistema", "sitio", "sol", "sopa", "suave",
    "suelo", "tabla", "tarde", "taza", "teatro", "techo", "teclado", "tecnico",
    "telefono", "tema", "temprano", "terminal", "terraza", "tiempo", "tienda",
    "tinta", "tipo", "tomate", "tonos", "trabajo", "trafico", "tranquilo", "tren",
    "tres", "union", "universidad", "vacaciones", "valencia", "validacion", "valor",
    "varios", "vecino", "veinte", "ventana", "verano", "verde", "verdes", "verduras",
    "verificado", "viaje", "viejo", "viento", "violaciones", "vista", "visualmente",
    "volumen", "zapatos",
}

DOMAIN_CONTEXT_CUES = {
    "molecula", "moleculas", "molecular", "moleculares", "ligando", "ligandos",
    "receptor", "receptores", "proteina", "proteinas", "docking", "acoplamiento",
    "corrida", "corridas", "dossier", "dosier", "dosierre", "expediente", "candidato",
    "candidatos", "analogo", "analogos", "serie", "alerta", "alertas", "regla",
    "reglas", "propiedad", "propiedades", "indice", "valor", "codigo", "editor",
    "catalogo", "panel", "historial", "canal", "riesgo", "cardiaco", "solubilidad",
    "afinidad", "afinidades", "poses", "poces", "pose", "exhaustividad", "rescoring",
    "experimental", "senales", "senal", "verificado", "dominio", "quinasa", "kinasa",
    "sitio", "activo", "bolsillo", "cavidad", "compuesto", "compuestos", "protonacion",
    "tautomeria", "estereoquimica", "solvatacion", "ionizado", "ion", "metalico",
    "catalitico", "catalitica", "cataliticos", "energia", "union", "masa", "anillo",
    "aromatico", "deposito", "cadena", "residuo", "residuos", "cofactor", "enlace",
    "enlaces", "hidrogeno", "ph", "fisiologico", "preparacion", "lote", "farmacoforo",
    "selectividad", "toxicidad", "conformacion", "conformador", "inhibidor",
    "ensayo", "cosolvente", "fragmento", "sustituyente", "sustituyentes", "hemo",
    "cristal", "cristalografica", "cristalografico", "estructura", "estructural",
    "diana", "metrica", "parametro", "parametros", "protocolo", "calibrado",
    "predicciones", "tabla", "informe", "valencia", "violaciones", "polar",
    "peso", "rotables", "geometrica", "validacion", "bloqueo", "mutado", "similitud",
    "farmaco", "reactividad", "grupo", "terminal", "paquete", "formato",
    "kilocalorias", "kalorias", "mol", "humana", "humano", "estandar",
    "semilla", "calculo", "geometrias", "controles", "descriptores", "peptido",
    "pliega", "superposicion", "asistente", "app", "aplicacion", "video", "render",
    # English MolDesign domain cues (for bilingual ES/EN dictation)
    "molecule", "ligand", "receptor", "protein", "affinity", "binding", "pocket",
    "compound", "target", "smiles", "open", "run", "export", "evaluate", "fold",
    "peptide", "assistant", "case", "dossier", "descriptor", "descriptors",
    # MolDesign ecosystem brand cues
    "molchat", "moldesign", "moldex", "molcy", "molpocket", "molflex", "molgraph",
    "rdkit", "esmfold", "rmsd", "vina", "pubchem", "chembl", "pdb", "ketcher",
}

# --- Module 2: Compositional IUPAC Prefixes & Roots (generalizes to UNSEEN molecules) ---
IUPAC_PREFIXES: dict[str, str] = {
    "ciclohexil": "ciclohexil",
    "cicloexil": "ciclohexil",
    "sikloeksil": "ciclohexil",
    "hidroxil": "hidroxil",
    "idroxil": "hidroxil",
    "hidroxi": "hidroxi",
    "idroxi": "hidroxi",
    "dimetil": "dimetil",
    "trimetil": "trimetil",
    "trietil": "trietil",
    "dietil": "dietil",
    "bencil": "bencil",
    "benzil": "bencil",
    "bensil": "bencil",
    "acetil": "acetil",
    "asetil": "acetil",
    "aceti": "acetil",
    "cloro": "cloro",
    "bromo": "bromo",
    "fluoro": "fluoro",
    "floro": "fluoro",
    "yodo": "yodo",
    "metil": "metil",
    "meti": "metil",
    "etil": "etil",
    "eti": "etil",
    "propil": "propil",
    "butil": "butil",
    "nitro": "nitro",
    "amino": "amino",
    "benzo": "benzo",
    "benso": "benzo",
    "fenil": "fenil",
    "ciclo": "ciclo",
    "siklo": "ciclo",
    "tetra": "tetra",
    "fosfo": "fosfo",
    "sulfo": "sulfo",
    "metalo": "metalo",
    "oxido": "oxido",
    "metoxi": "metoxi",
    "etoxi": "etoxi",
    "carboxi": "carboxi",
}

IUPAC_ROOTS: list[str] = [
    "benceno", "piperazina", "pirimidina", "quinazolina", "benzodiazepina",
    "quinolina", "piridina", "pirrolidina", "imidazol", "tiazol", "oxazol",
    "naftaleno", "cisteína", "uracilo", "salicílico", "cloroquina",
    "sulfonamida", "sulfóxido", "nitrilo", "amina", "amida", "oxigenasa",
    "colinesterasa", "diesterasa", "esterasa", "reductasa", "transferasa",
    "sintasa", "quinasa", "proteasa", "hidrolasa", "enzima", "convertasa",
    "ciclina", "floxacino", "prazol", "statina", "profeno", "barbital",
    # Additional canonical organic/IUPAC roots (protects valid compounds like aminopropeno, difenilacetileno, dimetilacetamida)
    "propeno", "propano", "buteno", "butano", "eteno", "etano", "metano",
    "acetileno", "acetamida", "acrilamida", "benzamida", "anilina", "fenol",
    "etanol", "metanol", "propanol", "acetona", "pirrol", "furano", "tiofeno",
]
IUPAC_ROOT_KEYS = [(r, es_phonetic(r), es_consonants(es_phonetic(r))) for r in IUPAC_ROOTS]
# Valid exact IUPAC prefixes for recognition of already-valid unseen IUPAC compounds
VALID_CANON_PREFIXES = sorted(set(IUPAC_PREFIXES.values()), key=len, reverse=True)
STITCH_IUPAC_PREFIXES = {p for p in VALID_CANON_PREFIXES if p not in ("oxido",)}
VALID_CANON_ROOTS = {fold(r) for r in IUPAC_ROOTS}


@dataclass
class EditRecord:
    raw: str
    corrected: str
    module: str
    reason: str


@dataclass
class AbstentionRecord:
    raw: str
    candidates: list[str]
    scores: list[float]
    reason: str


def _has_domain_context(text: str) -> bool:
    tokens = {fold(w) for w in re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+", text)}
    return bool(tokens & DOMAIN_CONTEXT_CUES)


def _is_valid_iupac_composition(word_fold: str) -> bool:
    """Return True if word_fold is already a valid Spanish IUPAC prefix+root composition."""
    if len(word_fold) < 8:
        return False
    for p in VALID_CANON_PREFIXES:
        if word_fold.startswith(p):
            rest = word_fold[len(p):]
            if rest in VALID_CANON_ROOTS:
                return True
    return False


def _match_root(obs_fragment: str) -> tuple[str, float] | None:
    obs_k = es_phonetic(obs_fragment)
    if len(obs_k) < 4:
        return None
    obs_c = es_consonants(obs_k)
    best_root = None
    best_score = 0.0
    for root, rk, rc in IUPAC_ROOT_KEYS:
        if obs_k == rk:
            return root, 1.0
        if abs(len(obs_k) - len(rk)) <= 3 and len(rk) >= 5:
            same_cons = (len(obs_c) >= 3 and obs_c == rc)
            if not same_cons and obs_k[:2] != rk[:2] and obs_k[-2:] != rk[-2:]:
                continue
            sim = _spanish_chem_sim(obs_k, rk)
            if same_cons and es_vowel_soft(obs_k) == es_vowel_soft(rk):
                sim = 1.0
            if sim > best_score:
                best_score = sim
                best_root = root
    if best_root and best_score >= 0.80:
        return best_root, best_score
    return None


def _apply_acronyms_and_loanwords(text: str, changes: list[EditRecord], *, force_domain: bool = False) -> str:
    """Module 1: Direct rules for MolDesign proper nouns (ES+EN), acronyms, and loanwords."""
    has_explicit_domain = _has_domain_context(text)
    in_domain = force_domain or has_explicit_domain

    # Tier A: Unambiguous MolDesign ecosystem proper nouns (ES + EN) — applied directly without modal!
    # Includes Spanish connected-speech liaison (e.g. "ejecute Smalsi" -> "ejecutes Molcy")
    brand_unambiguous: list[tuple[str, str, str]] = [
        (r"\b(ejecute|use|abra|abra[sz]?|lance|corra|muestre)\s+s(?:mol\s*[cszk][iy]|mals[iy]|molcy|malcy|molky)\b", r"\1s Molcy", "brand_liaison"),
        (r"\b(?:mol\s*design|moldesign|molde\s*sa[iy]n|moldisa[iy]n|mol\s*disa[iy]n|molde[sz]ing|molde[sz]ain|mole\s*design|mall\s*design|molde\s+sign|mol\s+de\s+sign|mall\s+de\s+sign|mold\s+design|mod\s+design|mod\s+de\s+sign|more\s+design)\b", "MolDesign", "brand_proper_noun"),
        (r"\b(?:mol\s*chat|molchat|mor\s*chat|morchat|molch[aá]t|mole\s*chat|mall\s*chat|mold\s*chat|mod\s*chat|mo\s+chat|mol\s+shad|mol\s+ch[aá]t)\b", "MolChat", "brand_proper_noun"),
        (r"\b(?:mol\s*dex|moldex|molde\s*ex|molde\s+x|mole\s*dex|mouldex|moldecks?|mold\s+decks?|mold\s*ex|mod\s*dex|moltex|moldes?\s+ex)\b", "Moldex", "brand_proper_noun"),
        (r"\b(?:s?molcy|mol\s*cy|s?molsi|mols[ií]|s?molci|mol\s+ci|s?molky|s?malcy|s?mals[iy]|malsey|molsey|mole\s*c|mol\s+sea|mol\s+see)\b", "Molcy", "brand_proper_noun"),
        (r"\b(?:mol\s*pocket|molpocket|mol\s*poquet|mol\s*poquit|mol\s*poket|mole\s*pocket|mole\s*poket|mall\s*pocket|mall\s*poket|mold\s*pocket|mod\s*pocket)\b", "MolPocket", "brand_proper_noun"),
        (r"\b(?:en|em)\s*(?:pufchem|pubchem|pupchem|pabchem|popchem|pubkem|pufkem)\b", "en PubChem", "brand_proper_noun"),
        (r"\b(?:pufchem|pubchem|pupchem|pabchem|popchem|pubkem|pufkem|pub\s+chem)\b", "PubChem", "brand_proper_noun"),
        (r"\bmod\s+design\b", "MolDesign", "brand_proper_noun"),
        (r"\b(?:mol\s*flex|molflex|mole\s*flex|mall\s*flex|mold\s*flex|mod\s*flex)\b", "MolFlex", "brand_proper_noun"),
        (r"\b(?:mol\s*graph|molgraph|mol\s*graf|mole\s*graph|mall\s*graph|mold\s*graph|mod\s*graph)\b", "MolGraph", "brand_proper_noun"),
        (r"\bus[aá]ndome\s+colocal\b", "usando Meeko local", "tool_name_coalesced"),
        (r"\bmecolocal\b", "Meeko local", "tool_name_coalesced"),
    ]

    out = text
    for pat, repl, reason in brand_unambiguous:
        def _sub_b(m: re.Match, _repl: str = repl, _reason: str = reason) -> str:
            raw = m.group(0)
            expanded = m.expand(_repl)
            if raw == expanded:
                return raw
            changes.append(EditRecord(raw=raw, corrected=expanded, module="brand", reason=_reason))
            return expanded
        out = re.sub(pat, _sub_b, out, flags=re.IGNORECASE)

    # Contextual "muchachos" -> "MolChat": only replace the real Spanish word "muchachos"
    # when accompanied by an app-action verb OR explicit lab/MolDesign domain context (never on "Hola muchachos, vamos a comer tacos").
    app_molchat = r"\b(abre|abrir|en|pregunta(?:le)?\s+a|dile\s+a|usa(?:ndo)?|panel\s+de|asistente|chat\s+de|open|ask|in)\s+(?:muchachos?|mol\s*cha[dt]|morchat)\b"
    def _sub_mc(m: re.Match) -> str:
        raw = m.group(0)
        repl = f"{m.group(1)} MolChat"
        changes.append(EditRecord(raw=raw, corrected=repl, module="brand", reason="brand_molchat_contextual"))
        return repl
    out = re.sub(app_molchat, _sub_mc, out, flags=re.IGNORECASE)

    if not in_domain:
        return out

    # Tier B: Domain-mode direct rules
    rules: list[tuple[str, str, str]] = [
        (r"\bmore\s+chat\b", "MolChat", "brand_molchat_direct"),
        *([(r"\bmuchachos?\b", "MolChat", "brand_molchat_direct")] if (has_explicit_domain or _has_domain_context(out)) else []),
        (r"\b(?:es\s+miles|esmails|es\s+mails|s\s+miles)\b", "SMILES", "acronym_phonetic"),
        (r"\b(?:autodoc\s*vina|auto\s*doc\s*vina|autodockvina|autodoctina|auto\s*doctina|oroactina)\b", "AutoDock Vina", "tool_name"),
        (r"\b(?:diking|doking|doquing|doquin|ducking|daking|daquin|duking)\b", "docking", "loanword_phonetic"),
        (r"\b(?:rescor[ií]n|rescorin|rescoring|rescori)\b", "rescoring", "loanword_phonetic"),
        (r"\b(?:admes|admed|admet|atmet|azmet|admen)\b", "ADMET", "acronym_phonetic"),
        (r"\b(?:lipinsk[yi]|lipinsqui|lipin[sz]ki|lipinzi)\b", "Lipinski", "proper_noun"),
        (r"\b(reglas?\s+de\s+)(?:beber|vever|veber)\b", r"\1Veber", "proper_noun_contextual"),
        (r"\b(alertas?\s+)(?:pines|peins|pains|paines|pints)\b", r"\1PAINS", "acronym_contextual"),
        (r"\btpsi\b", "TPSA y", "acronym_coalesced"),
        (r"\b(?:tpsa|tpca|t\s*p\s*s\s*a)\b", "TPSA", "acronym_phonetic"),
        (r"\b([íi]ndice\s+)(?:qe|qd|q\s*e|q\s*d|q\s+de|qed|que\s*de)\b", r"\1QED", "acronym_contextual"),
        (r"\b(?:egfr|e\s*g\s*f\s*r|de\s+jefe\s+r)\b", "EGFR", "acronym_phonetic"),
        (r"\b(?:v?mat\s*2|vmat2|be\s*mat\s*2)\b", "VMAT2", "acronym_phonetic"),
        (r"\b(canal\s+)(?:hrg|herg|h\s*e\s*r\s*g|erg)\b", r"\1hERG", "acronym_contextual"),
        (r"\bherg\b", "hERG", "acronym_case"),
        (r"\b(?:posee?\s+boosters?|pos\s*busters?|pose\s*busters?)\b", "PoseBusters", "tool_name"),
        (r"\b(?:mico|meeco|miko)\s+local\b", "Meeko local", "tool_name"),
        (r"\b(editor\s+)(?:quecher|kecher|ketcher|catcher)\b", r"\1Ketcher", "tool_name_contextual"),
        (r"\b(?:rd\s*ki[dt]|r\s*d\s*ki[dt]|erre\s+de\s+ki[dt]|erdeki[dt]|ardeki[dt]|rdkit)\b", "RDKit", "tool_name"),
        (r"\b(?:esm\s*fold|e\s*s\s*m\s*fold|esemfold|esmfold|ism\s*fol[dt])\b", "ESMFold", "tool_name"),
        (r"\b(?:r\s*m\s*s\s*d|rmsd|erre\s+eme\s+ese\s+de)\b", "RMSD", "acronym_case"),
        (r"\bpoces\b", "poses", "domain_seseo"),
        (r"\bposee\s+marca\b", "pose marca", "domain_word"),
        (r"\bdosierre\s+producible\b", "dossier reproducible", "domain_coalesced"),
        (r"\bd[óo]sier\b", "dossier", "domain_loanword"),
        (r"\b(?:kilo)?[ck]alor[íi]as\s+por\s+(?:m[óo]n|mol)\b", "kilocalorías por mol", "unit_phrase"),
    ]
    for pat, repl, reason in rules:
        def _sub(m: re.Match, _repl: str = repl, _reason: str = reason) -> str:
            raw = m.group(0)
            expanded = m.expand(_repl)
            if raw == expanded:
                return raw
            changes.append(EditRecord(raw=raw, corrected=expanded, module="acronyms", reason=_reason))
            return expanded
        out = re.sub(pat, _sub, out, flags=re.IGNORECASE)
    return out


class ChemicalNormalizerV2:
    """Hardened v2 offline chemical normalizer with abstention, IUPAC-first order, and fast indexing."""

    def __init__(self, glossary: list[str], *, margin: float = 0.06) -> None:
        self.margin = margin
        self.entries: list[dict] = []
        self.exact_folds: set[str] = set()
        self.protected_tokens: set[str] = set()
        # Allow multiple entries sharing the same phonetic key to detect exact-phonetic collisions too!
        self.exact_by_phon: dict[str, list[dict]] = defaultdict(list)
        # Fast pre-filter indexes (sub-2 ms even at 5,000+ terms)
        self.by_len_prefix2: dict[tuple[int, str], list[dict]] = defaultdict(list)
        self.by_len_suffix2: dict[tuple[int, str], list[dict]] = defaultdict(list)
        self.by_cons: dict[str, list[dict]] = defaultdict(list)
        self.by_suffix3: dict[str, list[dict]] = defaultdict(list)

        seen = set()
        for raw_term in glossary:
            term = raw_term.strip()
            tf = fold(term)
            if not term or tf in seen:
                continue
            seen.add(tf)
            self.exact_folds.add(tf)
            toks = term.split()
            for tok in toks:
                if len(fold(tok)) >= 5:
                    self.protected_tokens.add(fold(tok))
            keys = [es_phonetic(t) for t in toks]
            joined_key = "".join(keys)
            if len(joined_key) < 5:
                continue
            cons = es_consonants(joined_key)
            entry = {
                "term": term,
                "fold": tf,
                "toks": toks,
                "n_toks": len(toks),
                "keys": keys,
                "joined_key": joined_key,
                "cons": cons,
                "len_k": len(joined_key),
                "trigrams": _trigrams(joined_key),
            }
            self.entries.append(entry)
            self.exact_by_phon[joined_key].append(entry)
            self.by_len_prefix2[(len(joined_key), joined_key[:2])].append(entry)
            self.by_len_suffix2[(len(joined_key), joined_key[-2:])].append(entry)
            if len(cons) >= 4:
                self.by_cons[cons].append(entry)
            if len(joined_key) >= 4:
                self.by_suffix3[joined_key[-3:]].append(entry)

    def _fast_candidates(self, obs_k: str, margin_len: int) -> list[dict]:
        """O(1)-bucket candidate retrieval sharing first-2/last-2 phonetic chars OR exact consonant skeleton."""
        L0 = len(obs_k)
        p2, s2 = obs_k[:2], obs_k[-2:]
        obs_c = es_consonants(obs_k)
        seen_ids: set[int] = set()
        out: list[dict] = []
        # Exact consonant-skeleton matches (catches 'salvo tamul' / 'salvo tamuel' -> 'salbutamol', 'lo piramida' -> 'loperamida')
        if len(obs_c) >= 4:
            for e in self.by_cons.get(obs_c, ()):
                if abs(e["len_k"] - L0) <= margin_len + 1:
                    eid = id(e)
                    if eid not in seen_ids:
                        seen_ids.add(eid)
                        out.append(e)
        for L in range(max(5, L0 - margin_len), L0 + margin_len + 1):
            for bucket in (self.by_len_prefix2.get((L, p2)), self.by_len_suffix2.get((L, s2))):
                if not bucket:
                    continue
                for e in bucket:
                    eid = id(e)
                    if eid not in seen_ids:
                        seen_ids.add(eid)
                        out.append(e)
        return out

    def _score_probe(
        self,
        probe_k: str,
        active_folds: set[str],
        *,
        allowed_n_toks: tuple[int, ...] = (1,),
        len_margin: int = 2,
        min_sim: float = 0.84,
        min_len_k: int = 7,
        req_prefixes: tuple[str, ...] | None = None,
        req_suffix: str | None = None,
    ) -> list[tuple[float, float, dict]]:
        """Score glossary candidates against a single phonetic probe with strict safety filters."""
        if len(probe_k) < 5:
            return []
        obs_tg = _trigrams(probe_k)
        obs_cons = es_consonants(probe_k)
        scored: list[tuple[float, float, dict]] = []
        for e in self._fast_candidates(probe_k, len_margin):
            if e["n_toks"] not in allowed_n_toks:
                continue
            if e["fold"] in COMMON_ES_BLOCKLIST and e["fold"] != "ligando":
                continue
            tk = e["joined_key"]
            if len(tk) < min_len_k:
                continue
            if req_prefixes and not tk.startswith(req_prefixes):
                continue
            if req_suffix and not tk.endswith(req_suffix):
                continue
            same_cons = (len(obs_cons) >= 5 and obs_cons == e["cons"])
            if not same_cons and len(obs_tg & e["trigrams"]) < max(2, min(len(obs_tg), len(e["trigrams"])) // 3):
                continue
            raw_sim = _spanish_chem_sim(probe_k, tk)
            if raw_sim < min_sim:
                continue
            boost = 0.08 if e["fold"] in active_folds else 0.0
            scored.append((raw_sim + boost, raw_sim, e))
        scored.sort(key=lambda x: (-x[0], -x[1]))
        return scored

    def _pick_clear_winner(
        self,
        scored: list[tuple[float, float, dict]],
        *,
        min_unique: float = 0.88,
        min_competing: float = 0.90,
    ) -> tuple[dict, float, float] | None:
        """Return `(entry, top1_sim, gap)` only when the top candidate clears both threshold and margin."""
        if not scored:
            return None
        top1_eff, top1_sim, top1_e = scored[0]
        has_comp = len(scored) > 1
        top2_eff = scored[1][0] if has_comp else 0.0
        gap = top1_eff - top2_eff
        req = min_competing if has_comp else min_unique
        if top1_sim >= req and (not has_comp or gap >= self.margin):
            return top1_e, top1_sim, gap
        return None

    def _pre_split_fused_domain_words(
        self,
        text: str,
        changes: list[EditRecord],
        active_folds: set[str],
        *,
        force_domain: bool = False,
    ) -> str:
        """Split common Spanish ASR mega-fusions before lexicon/IUPAC passes (e.g. `eligandominoxidil`, `eligándome fobarbital`, `Agregan absilina`)."""
        if not force_domain and not _has_domain_context(text):
            return text
        out = text

        # 1) Fake Spanish clitic on `e?ligando` stealing the drug's first syllable:
        #    e.g. "eligándome fobarbital" -> "el ligando mefobarbital", "ligándose boflurano" -> "ligando sevoflurano",
        #         "eligándole bobunol" -> "el ligando levobunolol", "eligándote en apanor" -> "el ligando tenapanor"
        def _split_clitic_ligando(m: re.Match) -> str:
            raw = m.group(0)
            base_lig, clitic, mid, w_next = m.group(1), m.group(2), (m.group(3) or ""), m.group(4)
            wf_next = fold(w_next)
            if wf_next in COMMON_ES_BLOCKLIST or wf_next in self.exact_folds or es_phonetic(w_next) in self.exact_by_phon:
                return raw
            probe_k = es_phonetic(clitic + mid + w_next)
            # Check exact phonetic first
            ex = self.exact_by_phon.get(probe_k)
            if ex and len(ex) == 1 and ex[0]["n_toks"] == 1:
                prefix = "el ligando " if base_lig.lower().startswith("e") else "ligando "
                repl = prefix + ex[0]["term"]
                changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_ligando_clitic_exact"))
                return repl
            scored = self._score_probe(probe_k, active_folds, allowed_n_toks=(1,), len_margin=2, min_sim=0.85, min_len_k=7)
            win = self._pick_clear_winner(scored, min_unique=0.86, min_competing=0.89)
            if win:
                e, sim, gap = win
                prefix = "el ligando " if base_lig.lower().startswith("e") else "ligando "
                repl = prefix + e["term"]
                changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason=f"split_ligando_clitic({sim:.2f}, gap={gap:.2f})"))
                return repl
            return raw

        out = re.sub(
            r"\b(e?lig[aá]ndo)(me|se|le|te|la|lo|mo)\s+(?:(en|y|o)\s+)?([a-záéíóúüñ]{4,})\b",
            _split_clitic_ligando,
            out,
            flags=re.IGNORECASE,
        )

        # 2) Split "eligando<drug>" or "ligandox..." -> "el ligando <drug>" / "ligando <drug>"
        def _split_elig(m: re.Match) -> str:
            raw = m.group(0)
            base_lig, rest = m.group(1), m.group(2)
            rf = fold(rest)
            if rf in ("se", "le", "me", "te", "la", "lo", "les", "nos", "los", "las"):
                return raw
            prefix = "el ligando " if base_lig.lower().startswith("e") else "ligando "
            if base_lig.lower().startswith("e"):
                repl = f"{prefix}{rest}"
                changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_eligando_fusion"))
                return repl
            # For "ligando<rest>" without leading "e", require glossary hit (with or without shared 'o': "ligandoxamniquina")
            for cand_rest in (rest, "o" + rest):
                pk = es_phonetic(cand_rest)
                ex = self.exact_by_phon.get(pk)
                if ex and len(ex) == 1 and ex[0]["n_toks"] == 1:
                    repl = f"{prefix}{ex[0]['term']}"
                    changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_ligando_drug_fusion"))
                    return repl
                scored = self._score_probe(pk, active_folds, allowed_n_toks=(1,), len_margin=2, min_sim=0.88, min_len_k=7)
                win = self._pick_clear_winner(scored, min_unique=0.90, min_competing=0.92)
                if win:
                    repl = f"{prefix}{win[0]['term']}"
                    changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_ligando_drug_fusion"))
                    return repl
            return raw

        out = re.sub(r"\b(e?lig[aá]ndo)([a-záéíóúüñ]{4,})\b", _split_elig, out, flags=re.IGNORECASE)

        # 3) Fake imperative verb suffix (`Agregan absilina`, `Agregan y cotina`, `Agregas el inexor`, `Agregate trasflorotileno`)
        def _split_verb_liaison(m: re.Match) -> str:
            raw = m.group(0)
            verb, suf, mid, w_next, tail_lote = m.group(1), m.group(2), (m.group(3) or ""), m.group(4), (m.group(5) or "")
            wf_next = fold(w_next)
            if wf_next in COMMON_ES_BLOCKLIST or wf_next in self.exact_folds or es_phonetic(w_next) in self.exact_by_phon:
                return raw
            # Reconstruct candidate probes (handle "balote" -> final 'b' + " al lote", "alote" -> " al lote")
            tail_out = ""
            stem_w = w_next
            if tail_lote:
                tl = fold(tail_lote)
                if tl == "balote":
                    stem_w = w_next + "b"
                    tail_out = " al lote"
                elif tl == "alote":
                    tail_out = " al lote"
            suf_f = fold(suf)
            # Map verb-stolen suffix to plausible drug initial letters
            head_map = {"n": ("n",), "s": ("s", "e"), "te": ("t",)}
            req_heads = head_map.get(suf_f)
            probes = [es_phonetic(suf + mid + stem_w)]
            if suf_f == "s":
                # Also test Spanish initial "es-" / "ez-" when "s" was stolen (e.g. "Agregas lo pitante" -> "ezlopitant")
                probes.append(es_phonetic("e" + suf + mid + stem_w))
            for pk in probes:
                ex = self.exact_by_phon.get(pk)
                if ex and len(ex) == 1 and ex[0]["n_toks"] == 1:
                    repl = f"{verb} {ex[0]['term']}{tail_out}"
                    changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_verb_liaison_exact"))
                    return repl
                scored = self._score_probe(pk, active_folds, allowed_n_toks=(1,), len_margin=2, min_sim=0.86, min_len_k=7, req_prefixes=req_heads)
                win = self._pick_clear_winner(scored, min_unique=0.88, min_competing=0.90)
                if win:
                    e, sim, gap = win
                    repl = f"{verb} {e['term']}{tail_out}"
                    changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason=f"split_verb_liaison({sim:.2f}, gap={gap:.2f})"))
                    return repl
            return raw

        out = re.sub(
            r"\b(agrega|carga|prepara|eval[uú]a|verifica|compara|revisa|analiza|inspecciona)(n|s|te)\s+(?:(y|el|lo|la|en)\s+)?([a-záéíóúüñ]{4,})(?:\s+(balote|alote))?\b",
            _split_verb_liaison,
            out,
            flags=re.IGNORECASE,
        )

        # Standalone "eligándo" / "deligando"
        def _split_el_lig(m: re.Match) -> str:
            raw = m.group(0)
            repl = "del ligando" if raw.lower().startswith("d") else "el ligando"
            changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="split_article_ligando"))
            return repl
        out = re.sub(r"\b(?:delig[aá]ndo|elig[áa]ndo)\b", _split_el_lig, out, flags=re.IGNORECASE)

        # Normalize Spanish spoken Roman numerals right after enzymes/isoforms (e.g. "anhidrasa carbónica dos" -> "anhidrasa carbónica ii")
        def _sub_roman(m: re.Match) -> str:
            raw = m.group(0)
            num_map = {"dos": "II", "tres": "III"}
            repl = f"{m.group(1)} {num_map[m.group(2).lower()]}"
            changes.append(EditRecord(raw=raw, corrected=repl, module="boundary", reason="enzyme_roman_numeral"))
            return repl
        out = re.sub(r"\b(anhidra[sz]a\s+carb[oó]nica|ciclo?oxigenasa|fosfodiesterasa)\s+(dos|tres)\b", _sub_roman, out, flags=re.IGNORECASE)
        return out

    def _apply_iupac_morphology(self, text: str, changes: list[EditRecord], protected_indices: set[int] | None = None) -> str:
        """Module 2 (runs BEFORE fuzzy lexicon): stitch & normalize compositional IUPAC prefix+root molecules."""
        parts = re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+", text)
        widx = [i for i, p in enumerate(parts) if re.match(r"^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+$", p)]
        used: set[int] = set()

        for i in widx:
            wf = fold(parts[i])
            if wf in self.exact_folds or wf in self.protected_tokens or (wf.endswith("s") and wf[:-1] in self.exact_folds):
                used.add(i)

        # Pass A: 2-token split IUPAC molecules ("Dimetil Benceno", "hidroxiben seno", "acetil, salicílico", "fenilte asol")
        for pos in range(len(widx) - 1):
            i1, i2 = widx[pos], widx[pos + 1]
            if i1 in used and i2 in used:
                continue
            if not _is_joinable_separator("".join(parts[i1 + 1 : i2])):
                continue
            w1, w2 = parts[i1], parts[i2]
            if fold(w2) in FUNCTION_WORDS or fold(w1) in FUNCTION_WORDS:
                continue
            # Also don't join if w1+w2 is already a valid multi-word glossary term
            if fold(f"{w1} {w2}") in self.exact_folds:
                continue
            joined_fold = fold(w1 + w2)
            for p_key, p_canon in sorted(IUPAC_PREFIXES.items(), key=lambda kv: -len(kv[0])):
                if joined_fold.startswith(p_key) and len(joined_fold) >= len(p_key) + 5:
                    rest = joined_fold[len(p_key):]
                    matched = _match_root(rest)
                    if matched:
                        root, sim = matched
                        # Guard: avoid merging normal Spanish phrases (e.g. "metil" alone + unrelated word); require tight root match
                        if sim < 0.88:
                            continue
                        candidate = "oxidorreductasa" if (p_canon == "oxido" and root == "reductasa") else (p_canon + root)
                        raw_span = f"{w1} {w2}"
                        if fold(raw_span) != fold(candidate):
                            if w1[0].isupper() and (i1 == 0 or (i1 >= 2 and parts[i1 - 1].strip().endswith((".", "!", "?")))):
                                candidate = candidate[0].upper() + candidate[1:]
                            parts[i1] = candidate
                            for k in range(i1 + 1, i2 + 1):
                                parts[k] = ""
                            used.update({i1, i2})
                            changes.append(EditRecord(raw=raw_span, corrected=candidate, module="iupac_morph", reason=f"split_prefix_root({p_canon}+{root}, sim={sim:.2f})"))
                        break

        # Pass B: single-token IUPAC spelling fix ("Benzilpiperacina", "cicloexilamina", "hetoxibenceno", "metilteasol", "propiperacina", "tilsulfonamida", "utilamina")
        in_domain = _has_domain_context(text)
        for i in widx:
            if i in used:
                continue
            w = parts[i]
            wf = fold(w)
            if len(wf) < 8 or wf in COMMON_ES_BLOCKLIST or _is_valid_iupac_composition(wf):
                continue
            # Also skip if already exact phonetic match to a glossary drug (exact drug wins over generic morphology!)
            if es_phonetic(w) in self.exact_by_phon:
                continue
            # Candidate normalized forms: raw wf, plus silent-h strip (e.g. "hetoxibenceno" -> "etoxibenceno")
            wf_variants: list[tuple[str, float]] = [(wf, 0.84)]
            if wf.startswith("h") and not wf.startswith(("hidroxi", "hidroxil", "hexa", "hepta", "halo", "hetero", "hemo")):
                wf_variants.append((wf[1:], 0.92))
            fixed = False
            for cand_wf, req_sim in wf_variants:
                if len(cand_wf) < 8:
                    continue
                for p_key, p_canon in sorted(IUPAC_PREFIXES.items(), key=lambda kv: -len(kv[0])):
                    if cand_wf.startswith(p_key) and len(cand_wf) >= len(p_key) + 5:
                        rest = cand_wf[len(p_key):]
                        matched = _match_root(rest)
                        if matched:
                            root, sim = matched
                            if sim < req_sim:
                                continue
                            candidate = "oxidorreductasa" if (p_canon == "oxido" and root == "reductasa") else (p_canon + root)
                            if fold(w) != fold(candidate):
                                if w[0].isupper() and (i == 0 or (i >= 2 and parts[i - 1].strip().endswith((".", "!", "?")))):
                                    candidate = candidate[0].upper() + candidate[1:]
                                parts[i] = candidate
                                used.add(i)
                                changes.append(EditRecord(raw=w, corrected=candidate, module="iupac_morph", reason=f"single_prefix_root({p_canon}+{root}, sim={sim:.2f})"))
                            fixed = True
                            break
                if fixed:
                    break
            if fixed or not in_domain:
                continue
            # Domain-only exact-root recovery for swallowed 1-char IUPAC prefixes ("tilvenceno"->"etilbenceno", "tilsulfonamida"->"etilsulfonamida", "utilamina"->"butilamina", "propiperacina"->"propilpiperazina")
            for short_p, full_p, root_head in (("propi", "propil", "p"), ("util", "butil", ""), ("til", "etil", "")):
                if wf.startswith(short_p) and len(wf) >= len(short_p) + 5:
                    rest = wf[len(short_p):]
                    if root_head and not rest.startswith(root_head):
                        continue
                    matched = _match_root(rest)
                    if matched:
                        root, sim = matched
                        if sim >= 0.99:
                            candidate = full_p + root
                            if fold(w) != fold(candidate):
                                if w[0].isupper() and (i == 0 or (i >= 2 and parts[i - 1].strip().endswith((".", "!", "?")))):
                                    candidate = candidate[0].upper() + candidate[1:]
                                parts[i] = candidate
                                used.add(i)
                                changes.append(EditRecord(raw=w, corrected=candidate, module="iupac_morph", reason=f"swallowed_iupac_prefix({full_p}+{root})"))
                            break

        return "".join(parts)

    def _stitch_split_iupac(self, text: str, changes: list[EditRecord]) -> str:
        """Post-lexicon stitch for exact canonical IUPAC prefix + root separated by a space (e.g. `nitro imidazol` -> `nitroimidazol`)."""
        parts = re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+", text)
        widx = [i for i, p in enumerate(parts) if re.match(r"^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+$", p)]
        for pos in range(len(widx) - 1):
            i1, i2 = widx[pos], widx[pos + 1]
            if not parts[i1] or not parts[i2]:
                continue
            if "".join(parts[i1 + 1 : i2]) != " ":
                continue
            w1, w2 = parts[i1], parts[i2]
            f1, f2 = fold(w1), fold(w2)
            if f1 in STITCH_IUPAC_PREFIXES and f2 in VALID_CANON_ROOTS and fold(f"{w1} {w2}") not in self.exact_folds:
                candidate = f1 + w2.lower()
                if w1[0].isupper() and (i1 == 0 or (i1 >= 2 and parts[i1 - 1].strip().endswith((".", "!", "?")))):
                    candidate = candidate[0].upper() + candidate[1:]
                raw_span = f"{w1} {w2}"
                parts[i1] = candidate
                for k in range(i1 + 1, i2 + 1):
                    parts[k] = ""
                changes.append(EditRecord(raw=raw_span, corrected=candidate, module="iupac_morph", reason=f"post_stitch({f1}+{f2})"))
        return "".join(parts)

    def _apply_lexicon(
        self,
        text: str,
        changes: list[EditRecord],
        abstentions: list[AbstentionRecord],
        active_folds: set[str],
        *,
        force_domain: bool = False,
    ) -> str:
        parts = re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+", text)
        widx = [i for i, p in enumerate(parts) if re.match(r"^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]+$", p)]
        used: set[int] = set()
        in_domain = force_domain or _has_domain_context(text)

        # Pass 0A: Priority exact multi-token phonetic joins BEFORE single-token locking!
        # Prevents subwords like "barbital", "fentanilo", "pindolol", "aminosalicílico" from blocking exact longer compounds
        # ("buto barbital" -> "butobarbital", "lo fentanilo" -> "lofentanilo", "me pindolol" -> "mepindolol", "ácido para aminosalicílico").
        if in_domain:
            for span_len in (4, 3, 2):
                for pos in range(len(widx) - span_len + 1):
                    span = widx[pos : pos + span_len]
                    if any(i in used for i in span):
                        continue
                    if any(not _is_joinable_separator("".join(parts[span[k] + 1 : span[k + 1]])) for k in range(span_len - 1)):
                        continue
                    raw_words = [parts[i] for i in span]
                    raw_folds = [fold(w) for w in raw_words]
                    raw_span = "".join(parts[span[0] : span[-1] + 1])
                    if raw_folds[-1] in FUNCTION_WORDS:
                        continue
                    if all(w in COMMON_ES_BLOCKLIST for w in raw_folds):
                        continue
                    obs_joined = es_phonetic("".join(raw_words))
                    if len(obs_joined) < 7:
                        continue
                    exact_list = self.exact_by_phon.get(obs_joined)
                    if not exact_list or len(exact_list) != 1:
                        continue
                    chosen = exact_list[0]
                    if not (chosen["n_toks"] <= span_len <= min(4, chosen["n_toks"] + 2)):
                        continue
                    # If first token is a function word, require strict phonetic head match AND do not swallow a real preposition/conjunction before an exact standalone drug
                    if raw_folds[0] in FUNCTION_WORDS:
                        allowed_heads = PREFIX_HEAD_GUARD.get(raw_folds[0])
                        if not allowed_heads or not chosen["joined_key"].startswith(allowed_heads):
                            continue
                        if raw_folds[0] not in ("me", "lo") and fold(" ".join(raw_words[1:])) in self.exact_folds:
                            continue
                    if fold(raw_span) != chosen["fold"]:
                        repl = chosen["term"]
                        if raw_folds[0] == "de" and pos > 0 and fold(parts[widx[pos - 1]]) in NEEDS_DE_BEFORE:
                            repl = "de " + repl
                        self._commit(parts, span, repl, raw_span, raw_words[0], "lexicon", "exact_phonetic_multi_priority", used, changes)

        # Pass 0B: Protect exact glossary matches, their Spanish plurals, AND valid IUPAC compositions!
        for wi in widx:
            if wi in used:
                continue
            wf = fold(parts[wi])
            if (
                wf in self.exact_folds
                or (wf.endswith("s") and wf[:-1] in self.exact_folds)
                or (wf.endswith("es") and wf[:-2] in self.exact_folds)
                or _is_valid_iupac_composition(wf)
            ):
                used.add(wi)
        for e in self.entries:
            if e["n_toks"] > 1:
                nt = e["n_toks"]
                for pos in range(len(widx) - nt + 1):
                    span = widx[pos : pos + nt]
                    if any(i in used for i in span):
                        continue
                    raw_slice = "".join(parts[span[0] : span[-1] + 1])
                    if fold(" ".join(parts[i] for i in span)) == e["fold"]:
                        if "," in raw_slice and all(_is_joinable_separator("".join(parts[span[k] + 1 : span[k + 1]])) for k in range(nt - 1)):
                            self._commit(parts, span, e["term"], raw_slice, parts[span[0]], "boundary", "remove_stray_comma", used, changes)
                        else:
                            used.update(span)

        # Pass 1: Fast span-centric matching (4-token for long split chemicals/enzymes, then 3, 2, 1)
        for span_len in (4, 3, 2, 1):
            for pos in range(len(widx) - span_len + 1):
                span = widx[pos : pos + span_len]
                if any(i in used for i in span):
                    continue
                if span_len > 1 and any(not _is_joinable_separator("".join(parts[span[k] + 1 : span[k + 1]])) for k in range(span_len - 1)):
                    continue
                # Preserve exact raw slice including commas so audit pills accurately show e.g. "Ácido, acetil, salicílico"
                raw_words = [parts[i] for i in span]
                raw_span = "".join(parts[span[0] : span[-1] + 1])
                raw_folds = [fold(w) for w in raw_words]
                has_comma = ("," in raw_span)
                next_word = fold(parts[widx[pos + span_len]]) if (pos + span_len) < len(widx) else ""
                prev_word = fold(parts[widx[pos - 1]]) if pos > 0 else ""

                # Guard against Spanish common words & reflexive gerunds ("ligándose", "ligándole", "ligándola", "usándome")
                if span_len == 1:
                    w0f = raw_folds[0]
                    if w0f in COMMON_ES_BLOCKLIST:
                        continue
                    if re.search(r"(andose|andole|andola|andolo|andome|andote|endose|endole)$", w0f):
                        continue

                obs_joined = es_phonetic("".join(raw_words))
                if len(obs_joined) < 5:
                    continue
                # 4-token spans only apply to long chemical/biological names (>= 14 phonetic chars) and never end with loose function words
                if span_len == 4:
                    if not in_domain or len(obs_joined) < 14:
                        continue
                    if raw_folds[-1] in FUNCTION_WORDS and raw_folds[-1] != "lo":
                        continue
                    if raw_folds[0] in FUNCTION_WORDS and raw_folds[0] not in PREFIX_HEAD_GUARD:
                        continue

                # 1A) O(1) Exact phonetic hash lookup (works for 1..4 token splits AND 1-token fused multi-word terms like "Aminotransferazabióa")
                exact_list = self.exact_by_phon.get(obs_joined)
                if exact_list:
                    valid_exact = [
                        e for e in exact_list
                        if (e["n_toks"] <= span_len <= min(4, e["n_toks"] + 2))
                        or (span_len == 1 and e["n_toks"] == 2 and len(obs_joined) >= 12)
                    ]
                    if valid_exact:
                        if span_len >= 3 and valid_exact[0]["n_toks"] == 1 and not (in_domain and len(obs_joined) >= 9):
                            valid_exact = []
                        elif span_len > 1 and all(w in COMMON_ES_BLOCKLIST for w in raw_folds) and not (in_domain and len(obs_joined) >= 8):
                            valid_exact = []
                        elif span_len > 1 and raw_folds[-1] in FUNCTION_WORDS:
                            if raw_folds[-1] == "lo":
                                valid_exact = [e for e in valid_exact if e["joined_key"].endswith("lo")]
                            else:
                                valid_exact = []
                        elif span_len > 1 and raw_folds[0] in FUNCTION_WORDS:
                            allowed_heads = PREFIX_HEAD_GUARD.get(raw_folds[0])
                            if not allowed_heads:
                                valid_exact = []
                            else:
                                valid_exact = [e for e in valid_exact if e["joined_key"].startswith(allowed_heads)]
                    if valid_exact:
                        # Disambiguate if multiple drugs share exact same phonetic key
                        if len(valid_exact) == 1:
                            chosen = valid_exact[0]
                            if fold(raw_span) != chosen["fold"]:
                                repl = chosen["term"]
                                if span_len > 1 and raw_folds[0] == "de" and prev_word in NEEDS_DE_BEFORE:
                                    repl = "de " + repl
                                self._commit(parts, span, repl, raw_span, raw_words[0], "lexicon", "exact_phonetic", used, changes)
                                continue
                        else:
                            active_hits = [e for e in valid_exact if e["fold"] in active_folds]
                            if len(active_hits) == 1:
                                chosen = active_hits[0]
                                if fold(raw_span) != chosen["fold"]:
                                    self._commit(parts, span, chosen["term"], raw_span, raw_words[0], "lexicon", "exact_phonetic_session", used, changes)
                                    continue
                            else:
                                abstentions.append(AbstentionRecord(
                                    raw=raw_span,
                                    candidates=[e["term"] for e in valid_exact[:3]],
                                    scores=[1.0] * min(3, len(valid_exact)),
                                    reason="ambiguous_exact_phonetic",
                                ))
                                used.update(span)
                                continue

                if not in_domain:
                    continue

                # 1B) Clean Spanish preposition/word coalescence BEFORE generic fuzzy (exact + tight fuzzy on fused trailing words!)
                if span_len == 1:
                    w0 = raw_words[0]
                    w0_fold = raw_folds[0]
                    # Leading "de" fused onto target: "decribado" -> "de cribado"
                    for pre_raw, pre_out in (("del", "del "), ("de", "de "), ("el", "el "), ("la", "la ")):
                        if w0_fold.startswith(pre_raw) and len(w0_fold) >= 6 + len(pre_raw):
                            rest_k = es_phonetic(w0_fold[len(pre_raw):])
                            e_list = self.exact_by_phon.get(rest_k)
                            if e_list and len(e_list) == 1 and e_list[0]["n_toks"] == 1:
                                self._commit(parts, span, pre_out + e_list[0]["term"], raw_span, w0, "lexicon", f"fused_prefix_{pre_raw}", used, changes)
                                break
                    if span[0] in used:
                        continue

                    # Exact trailing word fused onto target: "homeprasola" -> "omeprazol a", "Medforminal" -> "metformina al", "cerotoninantes" -> "serotonina antes"
                    for suf_raw, suf_out in (("antes", " antes"), ("al", " al"), ("a", " a"), ("en", " en"), ("el", " el")):
                        if w0_fold.endswith(suf_raw) and len(w0_fold) >= 6 + len(suf_raw):
                            stems = [w0_fold[: -len(suf_raw)]]
                            if suf_raw in ("antes", "al"):
                                stems.append(w0_fold[: -len(suf_raw)] + "a")
                            matched_suf = None
                            for st in stems:
                                e_list = self.exact_by_phon.get(es_phonetic(st))
                                if e_list and len(e_list) == 1 and e_list[0]["n_toks"] == 1:
                                    matched_suf = e_list[0]
                                    break
                            if matched_suf:
                                self._commit(parts, span, matched_suf["term"] + suf_out, raw_span, w0, "lexicon", f"fused_suffix_{suf_raw}", used, changes)
                                break
                    if span[0] in used:
                        continue

                # 1B-ii) Tight fuzzy recovery for multi/single-token fused trailing "antes" / "a" before "al"/"lote" / "ad" before "lote"
                # e.g. "de flaza cortantes" -> "de deflazacort antes", "Leor o propicinantes" -> "levodropropizina antes",
                #      "para Miracetama al" -> "pramiracetam al", "cortesomiva al" -> "bortezomib al", "mi conozola lote" -> "miconazol al lote"
                if span_len in (1, 2, 3) and not has_comma:
                    last_f = raw_folds[-1]
                    suf_candidates: list[tuple[str, str, str]] = []  # (trimmed_last, trailing_out, tag)
                    if last_f.endswith("antes") and len(last_f) >= 8:
                        base_last = last_f[:-5]
                        suf_candidates.append((base_last, " antes", "antes"))
                        suf_candidates.append((base_last + "a", " antes", "antes_a"))
                    elif last_f.endswith("a") and len(last_f) >= 7 and next_word == "al":
                        suf_candidates.append((last_f[:-1], "", "trailing_a_before_al"))
                    elif last_f.endswith("a") and len(last_f) >= 6 and next_word == "lote":
                        suf_candidates.append((last_f[:-1], " al", "trailing_a_before_lote"))
                    elif last_f.endswith("ad") and len(last_f) >= 8 and next_word == "lote":
                        # "seritimidad lote" -> "ceritinib al lote" (b + al -> dad)
                        suf_candidates.append((last_f[:-2], " al", "trailing_ad_before_lote"))

                    if suf_candidates:
                        lead_ok = True
                        req_heads = None
                        if span_len > 1 and raw_folds[0] in FUNCTION_WORDS:
                            req_heads = PREFIX_HEAD_GUARD.get(raw_folds[0])
                            lead_ok = bool(req_heads) and (fold(" ".join(raw_words[1:])) not in self.exact_folds)
                        if lead_ok:
                            best_fused = None
                            for trimmed_last, trailing_out, tag in suf_candidates:
                                probe_k = es_phonetic("".join(raw_folds[:-1]) + trimmed_last)
                                if len(probe_k) < 7:
                                    continue
                                sc = self._score_probe(probe_k, active_folds, allowed_n_toks=(1,), len_margin=2, min_sim=0.86, min_len_k=7, req_prefixes=req_heads)
                                win = self._pick_clear_winner(sc, min_unique=0.87, min_competing=0.90)
                                if win and (best_fused is None or win[1] > best_fused[1]):
                                    best_fused = (win[0], win[1], win[2], trailing_out, tag)
                            if best_fused:
                                e_win, sim_w, gap_w, trailing_out, tag = best_fused
                                repl = e_win["term"] + trailing_out
                                if span_len > 1 and raw_folds[0] == "de" and prev_word in NEEDS_DE_BEFORE:
                                    repl = "de " + repl
                                self._commit(parts, span, repl, raw_span, raw_words[0], "lexicon", f"fused_fuzzy_{tag}({sim_w:.2f}, gap={gap_w:.2f})", used, changes)
                                continue

                # 1C) Indexed top-K phonetic fuzzy match WITH AMBIGUITY ABSTENTION!
                if span_len == 4:
                    # 4-token fuzzy strictly for very long multi-word / split chemical names (e.g. "ácido etilen de aminotetraacético", "el glucocidas a alfa")
                    if len(obs_joined) < 16 or (raw_folds[-1] in FUNCTION_WORDS and raw_folds[-1] != "lo"):
                        continue
                    if raw_folds[0] in FUNCTION_WORDS and raw_folds[0] not in PREFIX_HEAD_GUARD:
                        continue
                    len_margin = 3
                    min_sim_unique = 0.88
                    min_sim_competing = 0.91
                elif span_len == 3:
                    # 3-token fuzzy: allow controlled head-matched function words ("desde la faxina", "a mi famprina", "por actant alfa")
                    if len(obs_joined) < 9 or (raw_folds[-1] in FUNCTION_WORDS and raw_folds[-1] != "lo"):
                        continue
                    if raw_folds[0] in FUNCTION_WORDS and raw_folds[0] not in PREFIX_HEAD_GUARD:
                        continue
                    len_margin = 3 if len(obs_joined) >= 14 else 2
                    min_sim_unique = 0.89
                    min_sim_competing = 0.91
                else:
                    len_margin = 3 if len(obs_joined) >= 14 else 2
                    min_sim_unique = 0.85
                    min_sim_competing = 0.88

                # Build probes: primary obs_joined, PLUS elided-final-'a' probe when followed by "antes"/"al"/"a" (Spanish a+a elision!)
                probes: list[tuple[str, bool]] = [(obs_joined, False)]
                if next_word in ("antes", "al", "a") and not obs_joined.endswith("a") and not has_comma:
                    probes.append((obs_joined + "a", True))

                # Guard for leading function word splits: never swallow a function word if the remaining token(s) are ALREADY an exact glossary match;
                # and when "de" follows a noun that requires "de" (e.g. "afinidad de UACEPAM"), defer to Pass 1D so exact swallowed-prefix ("quazepam") beats fuzzy "diazepam"!
                lead_is_func = (span_len > 1 and raw_folds[0] in FUNCTION_WORDS)
                if lead_is_func:
                    if raw_folds[0] == "de" and prev_word in NEEDS_DE_BEFORE:
                        continue
                    rest_fold = fold(" ".join(raw_words[1:]))
                    rest_phon = es_phonetic("".join(raw_words[1:]))
                    if rest_fold in self.exact_folds or rest_phon in self.exact_by_phon:
                        continue

                best_by_entry: dict[int, tuple[float, float, dict]] = {}
                for probe_k, is_elided_a in probes:
                    obs_tg = _trigrams(probe_k)
                    obs_cons = es_consonants(probe_k)
                    for e in self._fast_candidates(probe_k, len_margin):
                        if e["fold"] in COMMON_ES_BLOCKLIST and e["fold"] != "ligando":
                            continue
                        if span_len == 4:
                            if e["n_toks"] not in (1, 2, 3, 4):
                                continue
                        elif span_len == 3:
                            if e["n_toks"] not in (1, 2, 3):
                                continue
                        elif span_len == 1 and len(probe_k) >= 12:
                            if e["n_toks"] not in (1, 2):
                                continue
                        elif not (e["n_toks"] <= span_len <= e["n_toks"] + 1):
                            continue

                        tk = e["joined_key"]
                        if len(tk) < 7:
                            continue
                        if is_elided_a and not tk.endswith("a"):
                            continue
                        is_extra_split = (span_len > e["n_toks"])
                        if is_extra_split:
                            if raw_folds[-1] in FUNCTION_WORDS:
                                if not (raw_folds[-1] == "lo" and tk.endswith("lo")):
                                    continue
                            if raw_folds[0] in FUNCTION_WORDS:
                                allowed_heads = PREFIX_HEAD_GUARD.get(raw_folds[0])
                                if not allowed_heads or not tk.startswith(allowed_heads):
                                    continue
                        elif raw_folds[0] in FUNCTION_WORDS and raw_folds[0] != e["toks"][0]:
                            # Never swallow e.g. "si" into a 2-token term that doesn't start with "si"
                            allowed_heads = PREFIX_HEAD_GUARD.get(raw_folds[0])
                            if not allowed_heads or not tk.startswith(allowed_heads):
                                continue
                        if span_len > 1 and all(w in COMMON_ES_BLOCKLIST for w in raw_folds):
                            continue
                        if raw_folds[-1].endswith("s") and not e["fold"].endswith("s") and probe_k == tk + "s":
                            continue
                        # Fast trigram OR exact consonant-skeleton pre-filter before weighted similarity
                        same_cons = (len(obs_cons) >= 5 and obs_cons == e["cons"])
                        if not same_cons and len(obs_tg & e["trigrams"]) < max(2, min(len(obs_tg), len(e["trigrams"])) // 3):
                            continue
                        raw_sim = _spanish_chem_sim(probe_k, tk)
                        if is_elided_a and raw_sim < 0.88 and probe_k[:2] != tk[:2]:
                            continue
                        if has_comma and raw_sim < 0.92:
                            continue
                        if raw_sim < 0.82:
                            continue
                        boost = 0.08 if e["fold"] in active_folds else 0.0
                        eff = raw_sim + boost
                        eid = id(e)
                        if eid not in best_by_entry or eff > best_by_entry[eid][0]:
                            best_by_entry[eid] = (eff, raw_sim, e)

                scored = sorted(best_by_entry.values(), key=lambda x: (-x[0], -x[1]))

                if scored:
                    top1_eff, top1_sim, top1_e = scored[0]
                    has_competitor = len(scored) > 1
                    top2_eff = scored[1][0] if has_competitor else 0.0
                    gap = top1_eff - top2_eff

                    # Shared first-token disambiguation boost (e.g. "ácido asparagúsico" vs "ácido zaragozico", "fosfato trisódico" vs "fosfato tricálcico")
                    if has_competitor and top1_e["n_toks"] >= 2 and scored[1][2]["n_toks"] >= 2:
                        top2_e = scored[1][2]
                        k0 = top1_e["keys"][0]
                        if k0 == top2_e["keys"][0] and len(k0) >= 4 and obs_joined.startswith(k0):
                            obs_tail = obs_joined[len(k0):]
                            t1_tail = top1_e["joined_key"][len(k0):]
                            t2_tail = top2_e["joined_key"][len(k0):]
                            if len(obs_tail) >= 5 and len(t1_tail) >= 5 and len(t2_tail) >= 5:
                                s1_tail = _spanish_chem_sim(obs_tail, t1_tail)
                                s2_tail = _spanish_chem_sim(obs_tail, t2_tail)
                                if s1_tail >= 0.85 and s1_tail > s2_tail:
                                    gap = max(gap, 0.75 * (s1_tail - s2_tail))

                    req_sim = min_sim_competing if has_competitor else min_sim_unique
                    if lead_is_func and span_len > top1_e["n_toks"]:
                        req_sim = max(req_sim, 0.90 if has_competitor else 0.88)

                    if top1_sim >= req_sim and (not has_competitor or gap >= self.margin):
                        repl = top1_e["term"]
                        if lead_is_func and raw_folds[0] == "de" and prev_word in NEEDS_DE_BEFORE:
                            repl = "de " + repl
                        elif lead_is_func and raw_folds[0] == "desde" and prev_word in NEEDS_DE_BEFORE:
                            repl = "de " + repl
                        self._commit(parts, span, repl, raw_span, raw_words[0], "lexicon", f"phonetic_fuzzy({top1_sim:.2f}, gap={gap:.2f})", used, changes)
                        continue
                    elif top1_sim >= 0.85 and has_competitor:
                        # Ambiguous between multiple close drugs -> ABSTAIN safely & offer top-3!
                        abstentions.append(AbstentionRecord(
                            raw=raw_span,
                            candidates=[x[2]["term"] for x in scored[:3]],
                            scores=[round(x[1], 3) for x in scored[:3]],
                            reason=f"ambiguous_fuzzy(top1={top1_sim:.2f}, gap={gap:.2f})",
                        ))
                        used.update(span)
                        continue

                # 1D-i) Spanish "del <rest>" -> "de <l-drug>" coalescence (e.g. "del humateperón" -> "de lumateperona", "del etermovil" -> "de letermovir")
                if span_len in (1, 2) and pos > 0 and prev_word == "del" and widx[pos - 1] not in used:
                    if raw_folds[0] not in COMMON_ES_BLOCKLIST and obs_joined not in self.exact_by_phon:
                        del_probes = ["l" + obs_joined]
                        if next_word in ("antes", "al", "a") and not obs_joined.endswith("a"):
                            del_probes.append("l" + obs_joined + "a")
                        del_best: dict[int, tuple[float, float, dict]] = {}
                        for pk in del_probes:
                            for eff, sim, e in self._score_probe(pk, active_folds, allowed_n_toks=(1, 2), len_margin=2, min_sim=0.86, min_len_k=7, req_prefixes=("l",)):
                                if pk.endswith("a") and pk != del_probes[0] and not e["joined_key"].endswith("a"):
                                    continue
                                if id(e) not in del_best or eff > del_best[id(e)][0]:
                                    del_best[id(e)] = (eff, sim, e)
                        del_scored = sorted(del_best.values(), key=lambda x: (-x[0], -x[1]))
                        win = self._pick_clear_winner(del_scored, min_unique=0.88, min_competing=0.90)
                        if win:
                            e_win, sim_w, gap_w = win
                            full_span = [widx[pos - 1]] + span
                            full_raw = "".join(parts[full_span[0] : full_span[-1] + 1])
                            self._commit(parts, full_span, "de " + e_win["term"], full_raw, parts[full_span[0]], "lexicon", f"del_l_split({sim_w:.2f}, gap={gap_w:.2f})", used, changes)
                            continue

                # 1D-ii) Spanish "de <rest>" -> "(de) <d-drug>" haplology (e.g. "de hermorfin" -> "de dermorfina", "de metadión" -> "de dimetadiona", "de Arunavid" -> "darunavir")
                if span_len in (1, 2) and pos > 0 and prev_word == "de" and widx[pos - 1] not in used:
                    if raw_folds[0] not in COMMON_ES_BLOCKLIST and obs_joined not in self.exact_by_phon:
                        # First check if `obs_joined` is an EXACT 1-char swallowed-prefix match (e.g. "de UACEPAM" -> "de quazepam", NEVER overwrite with fuzzy "diazepam"!)
                        exact_drop1 = [
                            e for e in self.by_suffix3.get(obs_joined[-3:], ())
                            if e["n_toks"] == span_len and len(e["joined_key"]) == len(obs_joined) + 1
                            and e["joined_key"][1:] == obs_joined
                            and not (e["fold"] in COMMON_ES_BLOCKLIST and e["fold"] != "ligando")
                        ]
                        if len(exact_drop1) == 1 and not exact_drop1[0]["joined_key"].startswith("d"):
                            self._commit(parts, span, exact_drop1[0]["term"], raw_span, raw_words[0], "lexicon", "swallowed_prefix_exact1", used, changes)
                            continue
                        de_probes = ["d" + obs_joined, "de" + obs_joined, "di" + obs_joined]
                        if next_word in ("antes", "al", "a") and not obs_joined.endswith("a"):
                            de_probes.extend(["d" + obs_joined + "a", "de" + obs_joined + "a", "di" + obs_joined + "a"])
                        de_best: dict[int, tuple[float, float, dict]] = {}
                        for pk in de_probes:
                            is_a_probe = (next_word in ("antes", "al", "a") and not obs_joined.endswith("a") and pk.endswith("a"))
                            for eff, sim, e in self._score_probe(pk, active_folds, allowed_n_toks=(1, 2), len_margin=2, min_sim=0.88, min_len_k=7, req_prefixes=("d",)):
                                if is_a_probe and not e["joined_key"].endswith("a"):
                                    continue
                                if id(e) not in de_best or eff > de_best[id(e)][0]:
                                    de_best[id(e)] = (eff, sim, e)
                        de_scored = sorted(de_best.values(), key=lambda x: (-x[0], -x[1]))
                        win = self._pick_clear_winner(de_scored, min_unique=0.885, min_competing=0.91)
                        if win:
                            e_win, sim_w, gap_w = win
                            prev2_word = fold(parts[widx[pos - 2]]) if pos >= 2 else ""
                            if prev2_word in NEEDS_DE_BEFORE:
                                # Keep grammatical "de", replace only the drug span!
                                self._commit(parts, span, e_win["term"], raw_span, raw_words[0], "lexicon", f"de_haplology({sim_w:.2f}, gap={gap_w:.2f})", used, changes)
                            else:
                                # "de" was actually the first syllable of the drug (e.g. "compuesto de clorfenamida" -> "compuesto diclorfenamida")
                                full_span = [widx[pos - 1]] + span
                                full_raw = "".join(parts[full_span[0] : full_span[-1] + 1])
                                self._commit(parts, full_span, e_win["term"], full_raw, parts[full_span[0]], "lexicon", f"de_haplology_merge({sim_w:.2f}, gap={gap_w:.2f})", used, changes)
                            continue

                # 1D-iii) General swallowed initial 1-2 chars after article/preposition (with ambiguity abstention!)
                if span_len in (1, 2) and pos > 0:
                    if prev_word in ("la", "el", "del", "de", "al", "incluye") and len(obs_joined) >= 6:
                        sw_scored: list[tuple[float, float, dict]] = []
                        for e in self.by_suffix3.get(obs_joined[-3:], ()):
                            if e["n_toks"] != span_len:
                                continue
                            if e["fold"] in COMMON_ES_BLOCKLIST and e["fold"] != "ligando":
                                continue
                            tk = e["joined_key"]
                            if not (len(obs_joined) + 1 <= len(tk) <= len(obs_joined) + 2):
                                continue
                            if len(tk) < 8:
                                continue
                            best_drop_sim = max(
                                _spanish_chem_sim(obs_joined, tk[d:])
                                for d in (1, 2) if len(tk) > d + 5
                            )
                            if best_drop_sim >= 0.88:
                                boost = 0.08 if e["fold"] in active_folds else 0.0
                                sw_scored.append((best_drop_sim + boost, best_drop_sim, e))
                        if sw_scored:
                            sw_scored.sort(key=lambda x: (-x[0], -x[1]))
                            s1_eff, s1_sim, s1_e = sw_scored[0]
                            has_comp = len(sw_scored) > 1
                            s2_eff = sw_scored[1][0] if has_comp else 0.0
                            gap = s1_eff - s2_eff
                            # Guard: require tight match (>=0.90 if unique, >=0.92 with clear gap if competing) so "estatina" abstains safely!
                            if (not has_comp and s1_sim >= 0.90) or (has_comp and s1_sim >= 0.92 and gap >= self.margin):
                                self._commit(parts, span, s1_e["term"], raw_span, raw_words[0], "lexicon", f"swallowed_prefix({s1_sim:.2f}, gap={gap:.2f})", used, changes)
                                continue
                            elif has_comp and s1_sim >= 0.90:
                                abstentions.append(AbstentionRecord(
                                    raw=raw_span,
                                    candidates=[x[2]["term"] for x in sw_scored[:3]],
                                    scores=[round(x[1], 3) for x in sw_scored[:3]],
                                    reason=f"ambiguous_swallowed_prefix(top1={s1_sim:.2f}, gap={gap:.2f})",
                                ))
                                used.update(span)
                                continue

        return "".join(parts)

    @staticmethod
    def _commit(
        parts: list[str],
        span: list[int],
        replacement: str,
        raw_span: str,
        first_raw: str,
        module: str,
        reason: str,
        used: set[int],
        changes: list[EditRecord],
    ) -> None:
        out = replacement
        if first_raw and first_raw[0].isupper() and out and out[0].islower() and not out.startswith(("de ", "del ", "el ", "la ")):
            if span[0] == 0 or (span[0] >= 2 and parts[span[0] - 1].strip().endswith((".", "!", "?"))):
                out = out[0].upper() + out[1:]
        parts[span[0]] = out
        for k in range(span[0] + 1, span[-1] + 1):
            parts[k] = ""
        used.update(span)
        changes.append(EditRecord(raw=raw_span, corrected=out, module=module, reason=reason))

    def normalize(
        self,
        text: str,
        *,
        active_terms: list[str] | None = None,
        assume_domain: bool = False,
        max_abstentions: int = 2,
    ) -> tuple[str, list[dict], list[dict]]:
        """Normalize ASR transcript. Returns `(normalized_text, edits, abstentions)`.

        `max_abstentions` caps UI disambiguation modals per message (default 2, keeping highest-confidence ties).
        In MolChat with an LLM active, `abstentions` can be passed as silent disambiguation hints instead of UI modals.
        """
        changes: list[EditRecord] = []
        abstentions: list[AbstentionRecord] = []
        active_folds = {fold(t) for t in (active_terms or [])}

        out = self._pre_split_fused_domain_words(text, changes, active_folds, force_domain=assume_domain)
        out = _apply_acronyms_and_loanwords(out, changes, force_domain=assume_domain)
        # IUPAC morphology runs BEFORE fuzzy lexicon so unseen valid IUPAC molecules are never overwritten by similar drugs!
        out = self._apply_iupac_morphology(out, changes)
        out = self._apply_lexicon(out, changes, abstentions, active_folds, force_domain=assume_domain)
        out = self._stitch_split_iupac(out, changes)
        # Rank & cap abstentions to keep UX clean (max 2 per message by default)
        if max_abstentions >= 0 and len(abstentions) > max_abstentions:
            abstentions.sort(key=lambda a: -(a.scores[0] if a.scores else 0.0))
            abstentions = abstentions[:max_abstentions]
        return out, [c.__dict__ for c in changes], [a.__dict__ for a in abstentions]


DEFAULT_GLOSSARY_PATH = Path(__file__).resolve().parent / "data" / "chemical_glossary.json"
_DEFAULT_NORMALIZER: ChemicalNormalizerV2 | None = None


def load_default_glossary(path: Path | None = None) -> list[str]:
    """Load the bundled offline chemical/pharma/target glossary."""
    target = path or DEFAULT_GLOSSARY_PATH
    if not target.is_file():
        return []
    data = json.loads(target.read_text(encoding="utf-8"))
    return [str(item) for item in data if isinstance(item, str) and item.strip()]


def load_default_normalizer(path: Path | None = None) -> ChemicalNormalizerV2:
    """Return a cached ChemicalNormalizerV2 instance backed by the bundled glossary."""
    global _DEFAULT_NORMALIZER
    if path is None and _DEFAULT_NORMALIZER is not None:
        return _DEFAULT_NORMALIZER
    norm = ChemicalNormalizerV2(load_default_glossary(path))
    if path is None:
        _DEFAULT_NORMALIZER = norm
    return norm
