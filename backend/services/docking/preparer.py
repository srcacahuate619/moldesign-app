"""
services/docking/preparer.py

Preparación del receptor para AutoDock Vina usando una estrategia explícita:

1. Descargar PDB raw del RCSB si no existe en el almacenamiento local.
2. Filtrar la cadena objetivo y eliminar aguas evidentes.
3. Ejecutar preparación real a PDBQT mediante Meeko si está disponible.

Importante:
Este módulo NO simula preparación química. Si la herramienta necesaria no está
disponible, falla con un error explícito para no introducir falsa ciencia.
"""

from __future__ import annotations

from utils.procesos import BANDERAS_SIN_VENTANA, communicate_managed

import asyncio
from functools import lru_cache
import hashlib
import importlib.metadata
import json
import math
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

from core.config import get_settings
from core.exceptions import ProteinPreparationError
from services.targets.perfil_receptor import (
    MODO_PDBQT,
    MODO_RESPETAR,
    distinto_del_automatico,
    extras_del_informe,
)
from utils.file_handlers import (
    StoragePath,
    download_pdb_from_rcsb,
    validate_pdbqt_content,
)
from utils.local_storage import exists, path_for, read_text, write_file, write_text
from utils.logger import get_logger

settings = get_settings()
log = get_logger(__name__)

_WATER_RESIDUES = {"HOH", "WAT", "DOD"}

# Residuos HETATM que NUNCA deben incluirse en el receptor.
# Incluye aguas, ligandos comunes co-cristalizados, lípidos y detergentes.
# Si un HETATM no está en esta lista pero tampoco es un aminoácido estándar,
# se excluye igualmente (ver _filter_pdb_content).
_STANDARD_RESIDUES = {
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
    # Variantes comunes de protonación / modificación que Meeko maneja
    "HID", "HIE", "HIP", "CYX", "ASH", "GLH",
    # Residuos modificados frecuentes en cryo-EM
    "MSE",  # selenometionina → tratada como MET
    "SEP", "TPO", "PTR",  # fosfo-residuos
    # Cofactores orgánicos esenciales (grupos prostéticos). Los METALES (ZN,
    # MG, NI...) NO van aquí: se conservan SOLO si el target los declara en
    # su cofactors_whitelist (metaloenzimas), porque un metal cristalográfico
    # accidental (Ni, Pt) rompe meeko ("no covalent radius") y contamina el
    # sitio en targets no-metálicos.
    "HEM", "HEC", "FAD", "NAD", "NAP", "FMN", "ATP", "ADP", "SAM",
    "SF4", "FES", "F3S",  # iron-sulfur clusters
}

# Metales que se conservan SOLO vía cofactors_whitelist (metaloenzimas).
_METAL_COFACTORS = {
    "ZN", "MG", "CA", "MN", "FE", "CU", "CO", "NI", "K", "NA", "CL",
    "AU", "HG", "PT", "CD", "GD", "XE", "KR", "SR", "PB", "IR", "OS",
}


@lru_cache(maxsize=1)
def _catalog_site_ligands() -> dict[str, str]:
    catalog = Path(__file__).resolve().parents[3] / "curated_targets.json"
    try:
        rows = json.loads(catalog.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {
        str(row["pdb_id"]).upper(): str(row["site_ligand"]).upper()
        for row in rows if row.get("site_ligand")
    }


def catalog_site_ligand(pdb_id: str) -> str | None:
    return _catalog_site_ligands().get(pdb_id.upper())


def ligando_del_sitio(pdb_id: str) -> str | None:
    """El ligando del cristal que la preparación retira: el del catálogo o, en un receptor propio, el que guarda su perfil.

    Una variante de un receptor del catálogo hereda el del padre (8UBR: sin él, la variante conservaba como cofactor
    los dos ATP del sitio, MET-01).
    """
    del_catalogo = catalog_site_ligand(pdb_id)
    if del_catalogo:
        return del_catalogo
    from services.targets import perfil_receptor
    perfil = perfil_receptor.cargar(pdb_id) if perfil_receptor.es_propio(pdb_id) else None
    valor = (perfil or {}).get("site_ligand")
    return str(valor).upper() if valor else None


@lru_cache(maxsize=1)
def _catalog_site_centers() -> dict[str, tuple[float, float, float]]:
    catalog = Path(__file__).resolve().parents[3] / "curated_targets.json"
    try:
        rows = json.loads(catalog.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {
        str(row["pdb_id"]).upper(): tuple(
            float(row[f"grid_center_{axis}"]) for axis in "xyz"
        )
        for row in rows
        if all(row.get(f"grid_center_{axis}") is not None for axis in "xyz")
    }

def catalog_site_center(pdb_id: str) -> tuple[float, float, float] | None:
    return _catalog_site_centers().get(pdb_id.upper())


def _resolve_executable(path_or_name: str) -> str | None:
    candidate = Path(path_or_name)
    if candidate.exists():
        return str(candidate)

    found = shutil.which(path_or_name)
    if found:
        return found

    scripts_dir = Path(sys.executable).resolve().parent

    # Try scripts_dir / path_or_name directly (e.g. for files with extensions in the bin/scripts folder)
    direct_candidate = scripts_dir / path_or_name
    if direct_candidate.exists():
        return str(direct_candidate)

    windows_candidate = scripts_dir / f"{path_or_name}.exe"
    if windows_candidate.exists():
        return str(windows_candidate)

    py_candidate = scripts_dir / f"{path_or_name}.py"
    if py_candidate.exists():
        return str(py_candidate)

    # En modo DESKTOP o cuando usamos python -m, el script esta dentro
    # de site-packages. Verificamos que el modulo se puede importar.
    if path_or_name in ("mk_prepare_receptor.py", "mk_prepare_receptor"):
        import importlib.util
        if importlib.util.find_spec("meeko.cli.mk_prepare_receptor"):
            return "mk_prepare_receptor.py"  # dummy, se usa python -m

    # Buscar en site-packages del usuario (Windows: AppData\Roaming\Python)
    try:
        import site
        user_site = site.getusersitepackages()
        if user_site:
            candidate = Path(user_site) / path_or_name
            if candidate.exists():
                return str(candidate)
    except Exception:
        pass

    return None


def _convert_mse_to_met(line: str) -> str | None:
    """Convierte un HETATM de selenometionina (MSE) a metionina (MET).

    RDKit no tiene radio covalente para Se, por lo que Meeko falla con
    "Element Se doesn't have an implemented covalent radius". La práctica
    estándar en preparación de receptores es convertir MSE → MET:
      - Residuo:  MSE → MET
      - Átomo SE  → SD, elemento SE → S  (el S de la metionina)

    Conserva la geometría y el esqueleto; solo cambia el nombre/átomo.
    Devuelve None si la línea no es convertible (no debería ocurrir).
    """
    try:
        if len(line) < 78:
            return None
        # Nombre de residuo (cols 18-20, 1-indexed → 17:20 en 0-indexed)
        new = line[:17] + "MET" + line[20:]
        # Átomo SE (cols 13-16 → 12:16) → SD; elemento SE (cols 77-78 → 76:78) → S
        atom_name = new[12:16]
        element = new[76:78].strip()
        if element == "SE":
            new = new[:76] + "S "
        if " SE" in new[12:16]:
            new = new[:12] + new[12:16].replace(" SE", " SD") + new[16:]
        return new
    except Exception:
        return None


def _filter_pdb_content(
    pdb_content: str,
    chain_id: str | set[str] | list[str] | tuple[str, ...],
    keep_hetatm: bool = False,
    cofactors_whitelist: list[str] | None = None,
    site_ligand: str | None = None,
) -> str:
    """
    Filtra la(s) cadena(s) de interés para preparación del receptor.

    `chain_id` admite una cadena o un conjunto de ellas. **Varias no significa
    "el oligómero entero"**: cuando el sitio de unión se forma ENTRE cadenas
    —la proteasa del VIH es el caso de libro—, conservar una sola deja al ligando
    acoplando contra media cavidad (doc 71, modo de fallo C). Quien pasa un
    conjunto es `prepare_target` en modo multicadena, y allí este filtro va
    SIEMPRE seguido de un recorte al sitio: sin ese recorte se reintroduciría el
    receptor de 10 MB que la v1.6 eliminó.

    Estrategia de filtrado (ortodoxo para docking molecular):
    1. Solo conserva la(s) cadena(s) especificada(s) (auth chain ID, col. 22).
    2. Elimina aguas (HOH, WAT, DOD).
    3. Por defecto, elimina TODOS los registros HETATM — ligandos co-cristalizados,
       colesterol, detergentes, iones, etc. NO deben estar en el receptor.
    4. Solo conserva ATOM records (aminoácidos estándar de la proteína).

    Si keep_hetatm=True, conserva HETATM que sean residuos estándar modificados
    (MSE, SEP, TPO, PTR) que Meeko sabe reconvertir. Esto es útil para
    proteínas con selenometioninas de cristalografía.

    Justificación científica:
    - En docking rígido contra un GPCR, el receptor debe contener SOLO la proteína.
    - Incluir ligandos co-cristalizados (ej. serotonina en 7E2Y) contamina el
      binding site y produce afinidades artificiales.
    - Incluir colesterol/lípidos de la membrana crea una envolvente no fisiológica.
    - Meeko (mk_prepare_receptor) añade hidrógenos polares y cargas Gasteiger
      solo a residuos proteicos reconocidos.

    Referencia: Morris et al. (2009) J Comput Chem 30:2785-2791.
    """
    cadenas = ({chain_id.strip()} if isinstance(chain_id, str)
               else {str(c).strip() for c in chain_id})
    etiqueta_cadena = "+".join(sorted(cadenas))

    filtered_lines: list[str] = []
    excluded_hetatm: dict[str, int] = {}  # residue_name → count (para logging)

    # Los átomos sin altloc son comunes a todas las conformaciones. Elegimos
    # sólo entre variantes no vacías, por ocupación acumulada y desempate
    # estable (A primero); la clave incluye insertion code.
    _variant_occupancy: dict[tuple[str, str, str], dict[str, float]] = {}
    for line in pdb_content.splitlines():
        if line[:6].strip() not in {"ATOM", "HETATM"} or len(line) < 27:
            continue
        variant = line[16:17].strip()
        if not variant:
            continue
        key = (line[21:22].strip() or "A", line[22:26].strip(), line[26:27])
        try:
            occupancy = float(line[54:60])
        except ValueError:
            occupancy = 0.0
        counts = _variant_occupancy.setdefault(key, {})
        counts[variant] = counts.get(variant, 0.0) + occupancy
    _chosen_altloc = {
        key: min(variants, key=lambda v: (-variants[v], v))
        for key, variants in _variant_occupancy.items()
    }
    if _chosen_altloc:
        log.info(
            "receptor_altloc_resueltos",
            chain=etiqueta_cadena,
            residues=len(_chosen_altloc),
            variants={"+".join(key): value for key, value in _chosen_altloc.items()},
        )

    for line in pdb_content.splitlines():
        record = line[:6].strip()
        if record not in {"ATOM", "HETATM", "TER", "END", "MODEL", "ENDMDL"}:
            continue

        if record in {"TER", "END", "MODEL", "ENDMDL"}:
            filtered_lines.append(line)
            continue

        residue_name = line[17:20].strip()
        current_chain = line[21].strip() or "A"

        residue_seq_raw = line[22:26].strip()
        try:
            residue_seq = int(residue_seq_raw)
        except ValueError:
            residue_seq = 0

        # --- Filtros básicos ---
        if residue_name in _WATER_RESIDUES:
            continue
        if current_chain not in cadenas:
            continue
        # Los átomos sin altloc se conservan siempre. La variante elegida se
        # normaliza a altloc vacío para que Meeko reciba un residuo coherente.
        variant = line[16:17].strip()
        if variant:
            key = (current_chain, residue_seq_raw, line[26:27])
            if variant != _chosen_altloc.get(key):
                continue
            line = line[:16] + " " + line[17:]

        # --- Filtro de HETATM: eliminar ligandos, lípidos, retener cofactores ---
        if record == "HETATM":
            if site_ligand and residue_name == site_ligand.upper():
                excluded_hetatm[residue_name] = excluded_hetatm.get(residue_name, 0) + 1
                continue
            is_metal = residue_name in _METAL_COFACTORS
            # v1.8.1: Selenometionina (MSE) → MET. El átomo SE no tiene radio
            # covalente en RDKit ("Element Se doesn't have an implemented
            # covalent radius") y rompe Meeko. La práctica estándar es
            # convertir la selenometionina a metionina (SE → SD, elemento S),
            # que Meeko sí parametriza. Se pierde el Se pero el esqueleto
            # proteico queda íntegro para docking rígido.
            if residue_name == "MSE":
                new_line = _convert_mse_to_met(line)
                if new_line:
                    filtered_lines.append(new_line)
                    continue
            if keep_hetatm and not is_metal and residue_name in _STANDARD_RESIDUES:
                # Residuo modificado reconocible (MSE, SEP, etc.) → conservar
                filtered_lines.append(line)
            elif cofactors_whitelist and (residue_name in cofactors_whitelist
                                          or (is_metal and residue_name in cofactors_whitelist)):
                # Cofactor orgánico o metal específico del receptor (whitelist
                # explícito del target) → conservar. Un metal NO whitelisted
                # se excluye (evita romper meeko en targets no-metálicos).
                filtered_lines.append(line)
            else:
                # Ligando, colesterol, solvente genérico, metal accidental → excluir
                excluded_hetatm[residue_name] = excluded_hetatm.get(residue_name, 0) + 1
            continue

        # ATOM records (aminoácidos estándar) → siempre conservar
        filtered_lines.append(line)

    # Logging de lo que se excluyó para trazabilidad
    if excluded_hetatm:
        log.info(
            "HETATM excluidos de la preparación del receptor",
            chain=etiqueta_cadena,
            excluded=excluded_hetatm,
            total_excluded=sum(excluded_hetatm.values()),
        )

    atom_count = sum(1 for l in filtered_lines if l.startswith("ATOM"))
    if atom_count == 0:
        raise ProteinPreparationError(
            pdb_id="unknown",
            step="chain_filtering",
            detail=(
                f"No quedaron átomos ATOM tras filtrar la cadena '{etiqueta_cadena}' "
                f"(HETATM excluidos: {excluded_hetatm or 'ninguno'}). "
                "Verifica el chain ID objetivo."
            ),
        )

    log.info(
        "PDB filtrado para preparación",
        chain=etiqueta_cadena,
        atom_records=atom_count,
        hetatm_excluded=sum(excluded_hetatm.values()),
    )

    return "\n".join(filtered_lines) + "\n"


def _recortar_al_sitio(
    filtered_content: str,
    *,
    pdb_id: str,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    cadenas: list[str],
) -> str:
    """Recorta un receptor multicadena al sitio, sin salir de memoria.

    Encadena `services/chemistry/protein_surgery.trim_to_pocket`, que ya está en
    producción para MM-GBSA y para la ventana de ProLIF, y que tiene las dos
    propiedades que hacen falta aquí: es **agnóstico a la cadena** —indexa por
    `(chain, resnum, inscode)`, así que conserva residuos de todas— y **nunca
    corta a mitad de residuo**, sin lo cual Meeko recibiría fragmentos de cadena
    principal y produciría basura.

    El radio NO es un parámetro: lo deriva `radio_para_caja` de la caja de este
    objetivo, de modo que ningún átomo que el ligando pueda tocar desde dentro
    de la caja se quede fuera del receptor. Ver su docstring para la medida.

    **El recorte es un paso de preparación, nunca una mutación del activo.** Se
    escribe en un temporal propio y el crudo del almacén no se toca; el receptor
    completo tiene que seguir intacto para el flujo de «crear variante», que
    parte de él.
    """
    from services.chemistry.protein_surgery import trim_to_pocket
    from services.docking.preparer_multichain import radio_para_caja

    radio = radio_para_caja(tuple(float(v) for v in size))
    atomos = [l for l in filtered_content.splitlines() if l.startswith(("ATOM", "HETATM"))]
    antes = len(atomos)

    # ── Cuantos atomos hay de verdad dentro del radio ───────────────────────
    #
    # Se mide AQUI y no se deduce del booleano de `trim_to_pocket`, porque ese
    # booleano es `n_kept > 0 and n_kept < n_total` y por tanto vale `False` en
    # DOS situaciones opuestas: cuando no hay nada cerca del centro -un defecto
    # real- y cuando TODO el receptor cabe dentro del radio, que no tiene nada
    # de malo. Confundirlas tumbaba la preparacion de los receptores pequeños:
    # 1C6X -proteasa del VIH, 1514 atomos, el centro exactamente sobre el
    # centroide de su ligando co-cristalizado y la cadena mas cercana a 4 Å-
    # moria con un mensaje que acusaba a la caja de estar mal.
    cx, cy, cz = (float(v) for v in center)
    dentro = 0
    for linea in atomos:
        try:
            dx = float(linea[30:38]) - cx
            dy = float(linea[38:46]) - cy
            dz = float(linea[46:54]) - cz
        except ValueError:
            continue
        if dx * dx + dy * dy + dz * dz <= radio * radio:
            dentro += 1
    if dentro == 0:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="trim_to_pocket",
            detail=(
                f"El centro {tuple(center)} no tiene ningún átomo de las cadenas "
                f"{'+'.join(cadenas)} a {radio:.1f} Å. O el centro del sitio está mal, "
                "o no corresponde a esta estructura. No se prepara un receptor a ciegas."
            ),
        )

    # `ignore_cleanup_errors`: en Windows no se puede borrar un archivo que
    # alguien tenga abierto, y aqui dentro corren procesos hijos -Meeko, Vina,
    # Open Babel- mas el antivirus escaneando lo recien escrito. Sin esto, la
    # limpieza puede levantar PermissionError DESPUES de que el trabajo haya
    # terminado bien, y tirar una corrida completa por no poder borrar un
    # temporal. Dejar un archivo suelto es mucho mejor que perder el resultado.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True, dir=settings.vina_temp_dir) as tmp:
        entrada = Path(tmp) / f"{pdb_id}_multicadena.pdb"
        salida = Path(tmp) / f"{pdb_id}_sitio.pdb"
        entrada.write_text(filtered_content, encoding="utf-8")
        # El segundo valor -«se recorto algo»- se ignora a proposito: vale
        # `False` tanto si no habia nada cerca del centro como si el receptor
        # entero cabia dentro del radio. Lo que decide ya se midio arriba.
        ruta, _ = trim_to_pocket(
            str(entrada), tuple(float(v) for v in center),
            radius=radio, output_pdb=str(salida),
            # SIN caps. PDBFixer reescribe el PDB por la topologia de OpenMM y
            # renombra las cadenas: sobre 6SX5 fundia A y su copia de simetria D
            # en una sola, y el receptor perdia media cavidad en silencio. Los
            # caps existen para MM-GBSA, donde un terminal roto falsea la
            # energia; aqui rompen la identidad de cadena de la que depende todo
            # lo demas.
            apply_caps=False,
        )
        contenido = Path(ruta).read_text(encoding="utf-8", errors="replace")

    despues = len([l for l in contenido.splitlines() if l.startswith(("ATOM", "HETATM"))])
    if despues == 0:
        # No deberia ocurrir habiendo atomos dentro del radio, pero un receptor
        # vacio es exactamente lo que Vina acoplaria contra el vacio sin
        # protestar.
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="trim_to_pocket",
            detail=(
                f"El recorte al sitio dejó el receptor sin átomos pese a haber {dentro} "
                f"dentro de {radio:.1f} Å del centro."
            ),
        )
    conservadas = sorted({l[21].strip() for l in contenido.splitlines()
                          if l.startswith(("ATOM", "HETATM")) and len(l) > 21})
    log.info(
        "receptor_multicadena_recortado",
        pdb_id=pdb_id, radio_A=round(radio, 1), cadenas_pedidas=cadenas,
        cadenas_conservadas=conservadas, atomos_antes=antes, atomos_despues=despues,
        atomos_dentro_del_radio=dentro,
    )
    return contenido


# ── Indice de ficheros PDB sueltos en el directorio de datos ────────────────
#
# Sustituye a un `glob("**/targets/**/{id}*")` que se ejecutaba una vez POR
# RECEPTOR. El catalogo tiene 380 entradas y el glob recorria entero el arbol de
# datos del usuario: 100 s medidos para abrir el catalogo, y creciendo con el
# uso.
#
# El indice se construye recorriendo el arbol UNA vez y se reutiliza durante
# `_TTL_INDICE` segundos. Dentro de una misma peticion -las 380 llamadas- hay un
# solo recorrido. Un fichero nuevo (un receptor recien descargado) aparece en el
# indice en cuanto vence el TTL; mientras tanto, la ruta exacta de la prioridad 2
# ya lo encuentra, porque es ahi donde se escriben las descargas.
_TTL_INDICE = 300.0
#: {raiz: (indice, vence_en)}. Una entrada por raiz indexada.
_indices: dict[str, tuple[dict[str, Path], float]] = {}
#: Subdirectorios que no contienen receptores del catalogo y que acumulan
#: salidas de corridas/render/descargas. Recorrerlos hacia el indice de PDBs
#: era el coste que crecia con el uso.
_DIRECTORIOS_EXCLUIDOS = frozenset({"runs", "molcy", "descargas"})


def _indexar_pdb_bajo(rama: Path, encontrado: dict[str, Path]) -> None:
    for actual, dirs, ficheros in os.walk(rama):
        dirs[:] = [d for d in dirs if d.lower() not in _DIRECTORIOS_EXCLUIDOS]
        for nombre in ficheros:
            if not nombre.endswith(".pdb"):
                continue
            fichero = Path(actual) / nombre
            if fichero.is_file():
                # El indice es insensible a mayusculas: eso cubre de una vez los
                # tres globs (exacto, upper, lower) que habia antes.
                encontrado.setdefault(fichero.stem.lower(), fichero)


def _construir_indice(raiz: Path, solo_bajo_targets: bool) -> dict[str, Path]:
    """{pdb_id en minusculas: ruta} de los .pdb bajo `raiz`.

    `solo_bajo_targets` limita la busqueda a subdirectorios llamados `targets`,
    que es lo que hacia el glob original del directorio de datos. Para la
    biblioteca de targets se recorre entera, como hacian sus tres globs.
    Se usa `os.walk` podando `runs`, `molcy` y `descargas` en vez de un
    `rglob` ciego que atraviese el arbol de salidas del usuario.
    """
    encontrado: dict[str, Path] = {}
    if not raiz.is_dir():
        return encontrado
    if not solo_bajo_targets:
        _indexar_pdb_bajo(raiz, encontrado)
        return encontrado
    for actual, dirs, _ficheros in os.walk(raiz):
        dirs[:] = [d for d in dirs if d.lower() not in _DIRECTORIOS_EXCLUIDOS]
        ramas_targets = [d for d in dirs if d == "targets"]
        for nombre in ramas_targets:
            _indexar_pdb_bajo(Path(actual) / nombre, encontrado)
        # `_indexar_pdb_bajo` ya recorre cada `targets/` entero (incluidos sus
        # descendientes); no se vuelve a entrar en ellos desde el walk padre.
        if ramas_targets:
            dirs[:] = [d for d in dirs if d not in ramas_targets]
    return encontrado


def _buscar_en_indice(raiz: Path, pdb_id: str, solo_bajo_targets: bool = False) -> Path | None:
    """Ruta indexada de `pdb_id` bajo `raiz`, o None. Reconstruye si vencio."""
    import time

    clave = str(raiz)
    ahora = time.monotonic()
    indice, vence = _indices.get(clave, ({}, 0.0))
    if ahora >= vence:
        indice = _construir_indice(raiz, solo_bajo_targets)
        _indices[clave] = (indice, ahora + _TTL_INDICE)

    ruta = indice.get(pdb_id.lower())
    # El indice puede estar rancio respecto al disco: se confirma antes de
    # devolver. Decir que un fichero esta cuando ya no esta es peor que no
    # encontrarlo.
    if (ruta is not None and ruta.is_file()
            and ruta.resolve().is_relative_to(raiz.resolve())):
        return ruta
    return None


def _buscar_en_indice_de_targets(pdb_id: str) -> Path | None:
    """Busca en los subdirectorios `targets/` del directorio de datos."""
    return _buscar_en_indice(
        Path(get_settings().local_data_dir), pdb_id, solo_bajo_targets=True
    )


def invalidar_indice_de_targets() -> None:
    """Fuerza la reconstruccion de todos los indices.

    Para las pruebas y para quien escriba un .pdb y necesite verlo ya, sin
    esperar al TTL.
    """
    _indices.clear()


def get_target_pdb_path(pdb_id: str) -> str:
    """Resuelve la ruta local al archivo PDB del target.

    Prioridad:
      1. Bundle del instalador: data/targets/{pdb_id}.pdb (offline, pre-cargado)
         o dentro de data/target_library/{area_key}/{pdb_id}.pdb
      2. ~MolDesign/data/targets/{pdb_id}.pdb (descargado/cacheado)
    """
    from services.targets.access import is_safe_local_target_id
    pdb_id_clean = pdb_id.strip()
    if not is_safe_local_target_id(pdb_id_clean):
        raise ValueError("Identificador de receptor inválido")

    # 1. Bundle directory (ships with installer, highest priority)
    root_dir = Path(__file__).resolve().parent.parent.parent.parent

    # 1a. Standard target path
    bundle = root_dir / "data" / "targets" / f"{pdb_id_clean}.pdb"
    if bundle.exists() and bundle.resolve().is_relative_to((root_dir / "data" / "targets").resolve()):
        return str(bundle)

    # 1b. Biblioteca de targets, por indice.
    #
    # Eran TRES globs recursivos por receptor -exacto, mayusculas, minusculas-
    # sobre `data/target_library`. El indice es insensible a mayusculas, asi que
    # una sola consulta cubre los tres casos. Ese directorio no viaja en el
    # paquete, de modo que esto no afectaba al usuario instalado; si mordia en
    # el arbol de desarrollo, y dejar el patron habria sido dejar puesta la
    # misma mina que costo 100 s en el catalogo.
    encontrada = _buscar_en_indice(root_dir / "data" / "target_library", pdb_id_clean)
    if encontrada is not None:
        return str(encontrada)

    # 2. Cache del escritorio.
    local = Path(settings.local_data_dir) / "targets" / f"{pdb_id_clean}.pdb"
    if local.exists() and local.resolve().is_relative_to((Path(settings.local_data_dir) / "targets").resolve()):
        return str(local)

    # Fallback: buscar en subdirectorios `targets/` anidados del directorio de
    # datos. Se hace sobre un INDICE con TTL, no con un glob por llamada.
    #
    # POR QUE. Esto era `local_dir.glob(f"**/targets/**/{pdb_id}*")`, un recorrido
    # recursivo del arbol de datos del usuario POR CADA receptor. El catalogo
    # tiene 380 y sus ficheros viajan comprimidos (`.pdb.gz`), asi que la ruta
    # exacta falla para 403 de 407 y todos caian aqui. Medido sobre un perfil con
    # 884 entradas: 248,9 ms por glob x 403 = 100 s para abrir el catalogo.
    #
    # Los tres sintomas que el usuario describio salen de esto: el reloj empieza
    # al ABRIR el catalogo -es por peticion, no de arranque-, no mejora nunca
    # -no habia cache- y empeora con el uso, porque el arbol que recorre es
    # justo donde se acumulan poses, dossiers y conformeros.
    encontrada = _buscar_en_indice_de_targets(pdb_id_clean)
    if encontrada is not None:
        return str(encontrada)

    # Return the path even if it doesn't exist yet (will be downloaded on demand).
    if not local.resolve().is_relative_to((Path(settings.local_data_dir) / "targets").resolve()):
        raise ValueError("Ruta de receptor fuera del directorio de datos")
    return str(local)


def pdb_para_rescoring(pdb_id: str) -> str:
    """El PDB que puntúan Model A y el selector de pose: la copia que escribe `prepare_target`.

    Esa copia sale del ensamblaje, filtrada como el receptor que se acopla (sin el ligando del cristal ni las aguas).
    `get_target_pdb_path` puede devolver antes el depósito entero de `data/target_library`, que no viaja en el
    instalador: en el árbol de desarrollo el rescoring veía otro receptor que el de la aplicación instalada.
    """
    from services.targets.access import is_safe_local_target_id
    pdb_id_clean = pdb_id.strip()
    if not is_safe_local_target_id(pdb_id_clean):
        raise ValueError("Identificador de receptor inválido")
    raiz = (Path(settings.local_data_dir) / "targets").resolve()
    local = Path(settings.local_data_dir) / "targets" / f"{pdb_id_clean.upper()}.pdb"
    if local.exists() and local.resolve().is_relative_to(raiz):
        return str(local)
    return get_target_pdb_path(pdb_id_clean)


def prepared_receptor_chains(pdbqt_content: str) -> set[str]:
    """Devuelve las cadenas proteicas declaradas por un receptor PDBQT.

    El cache histórico de receptores se indexa sólo por PDB ID. Por eso esta
    comprobación no es decorativa: evita reutilizar, por ejemplo, una cadena R
    cuando la corrida solicitó la A. Los registros sin cadena no se convierten
    en ``A``; una ausencia de procedencia no demuestra compatibilidad.
    """

    chains: set[str] = set()
    for line in pdbqt_content.splitlines():
        if not line.startswith(("ATOM", "HETATM")):
            continue
        if len(line) > 21:
            chain = line[21:22].strip()
            if chain:
                chains.add(chain)
    return chains


def prepared_receptor_matches_chain(
    pdbqt_content: str,
    chain_id: str | set[str] | list[str] | tuple[str, ...],
) -> bool:
    """Indica si un PDBQT cacheado representa exactamente las cadenas pedidas.

    Es lo que impide servir un receptor de una sola cadena a una corrida que pide
    el sitio multicadena, y al revés. El modo se deriva del catálogo, así que un
    cambio de anotación tiene que invalidar la caché sin que nadie se acuerde de
    borrarla: aquí se acuerda.
    """
    pedidas = ({chain_id.strip()} if isinstance(chain_id, str)
               else {str(c).strip() for c in chain_id})
    return prepared_receptor_chains(pdbqt_content) == pedidas


def derive_dynamic_box(source_pdb_content: str) -> dict[str, object] | None:
    """Deriva la caja dinámica con el algoritmo vivo usado por producción.

    Se recibe la estructura con el ligando cocristalizado aún presente.
    No ejecuta Meeko ni docking.
    """

    try:
        from services.chemistry.protein_surgery import compute_dynamic_box

        Path(settings.vina_temp_dir).mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            suffix=".pdb",
            mode="w",
            encoding="utf-8",
            delete=False,
            dir=settings.vina_temp_dir,
        ) as handle:
            handle.write(source_pdb_content)
            pdb_path = Path(handle.name)
        try:
            result = compute_dynamic_box(ligand_mol2=None, pdb_path=str(pdb_path))
        finally:
            pdb_path.unlink(missing_ok=True)
    except Exception as exc:
        log.warning("auto_box_derivation_failed", error=str(exc))
        return None

    center = tuple(float(value) for value in result.get("center", (0.0, 0.0, 0.0)))
    if center == (0.0, 0.0, 0.0):
        return None
    size = float(result["size"])
    return {
        "center": center,
        "size": size,
        "source": str(result.get("source", "unknown")),
    }


def source_for_dynamic_box(
    assembled_pdb: str,
    chains: set[str],
    site_ligand: str | None = None,
    reference_center: tuple[float, float, float] | None = None,
) -> str:
    """Selecciona una copia del ligando de sitio en el ensamblaje.

    Si el catálogo ya fija un centro, la copia más cercana a él es la misma
    que sustentó esa anotación. Sin ese dato no se inventa una preferencia.
    """
    selected_copy: tuple[str, str, str] | None = None
    if site_ligand and reference_center is not None:
        copies: dict[tuple[str, str, str], list[tuple[float, float, float]]] = {}
        for line in assembled_pdb.splitlines():
            if (not line.startswith("HETATM")
                or (line[21:22].strip() or "A") not in chains
                or line[17:20].strip() != site_ligand.upper()):
                continue
            key = (line[21:22].strip() or "A", line[22:26].strip(), line[26:27])
            try:
                point = tuple(float(line[i:i + 8]) for i in (30, 38, 46))
            except ValueError:
                continue
            copies.setdefault(key, []).append(point)
        if copies:
            selected_copy = min(
                copies,
                key=lambda key: (
                    math.dist(
                        tuple(sum(p[i] for p in copies[key]) / len(copies[key])
                              for i in range(3)),
                        reference_center,
                    ),
                    key,
                ),
            )
    return "\n".join(
        line for line in assembled_pdb.splitlines()
        if not line.startswith(("ATOM", "HETATM"))
        or ((line[21:22].strip() or "A") in chains
            and (not line.startswith("HETATM")
                 or (not site_ligand or line[17:20].strip() == site_ligand.upper())
                 and (selected_copy is None or (
                     line[21:22].strip() or "A", line[22:26].strip(), line[26:27]
                 ) == selected_copy)))
    ) + "\n"


def resolve_effective_docking_box(
    *,
    pdb_id: str,
    chain_id: str,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    site_chains: list[str] | None = None,
) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    """Resuelve la caja que deben recibir tanto Meeko como Vina.

    Antes la caja dinámica se calculaba dentro de :func:`prepare_target`, pero
    ese valor local no regresaba al caller y Vina seguía recibiendo ``(0,0,0)``.
    Esta función hace explícita la resolución para que no existan dos cajas en
    una misma corrida.
    """

    normalized_center = tuple(float(value) for value in center)
    normalized_size = tuple(float(value) for value in size)
    if normalized_center != (0.0, 0.0, 0.0):
        return normalized_center, normalized_size

    source_path = receptor_source_path_no_network(pdb_id)
    if source_path is None:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="dynamic_box_source",
            detail="No existe el PDB fuente necesario para derivar la caja de docking.",
        )
    original = source_path.read_text(encoding="utf-8", errors="replace")
    from services.chemistry.ensamblaje_biologico import generar_unidad_biologica
    assembled = generar_unidad_biologica(original, pdb_id=pdb_id).pdb
    site = {str(c).strip() for c in (site_chains or []) if str(c).strip()}
    chains = site if len(site) > 1 else {chain_id.strip()}
    source_with_ligand = source_for_dynamic_box(
        assembled, chains, ligando_del_sitio(pdb_id), catalog_site_center(pdb_id)
    )
    derived = derive_dynamic_box(source_with_ligand)
    if derived is None:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="dynamic_box_derivation",
            detail=(
                "La caja no está definida y no pudo derivarse del receptor filtrado. "
                "La corrida se detiene antes de enviar un centro (0,0,0) a Vina."
            ),
        )
    if "PROTEIN_ATOM_FALLBACK" in derived["source"]:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="dynamic_box_without_site_ligand",
            detail=("La caja dinámica sólo encontró el centroide de la proteína. "
                    "Se necesita una caja explícita o un ligando de sitio identificado."),
        )
    derived_center = tuple(derived["center"])
    derived_size = float(derived["size"])
    return derived_center, (derived_size, derived_size, derived_size)


#: v6: cofactores sin plantilla a más de MARGEN_SITIO_A se retiran en vez de bloquear.
#: v7: cadenas laterales incompletas truncadas a ALA o GLY, conservando sólo
#: átomos observados (PDBFixer no es reproducible; ver
#: `truncar_cadenas_laterales_incompletas`), y plantillas locales de cofactores
#: (`backend/data/meeko_templates/`). Cambia los bytes de esos receptores.
#: Cada corrida la sella en `execution_provenance.receta_receptor`.
RECEPTOR_RECIPE_VERSION = 7

RUTA_PLANTILLAS_COFACTORES = (
    Path(__file__).resolve().parents[2] / "data" / "meeko_templates" / "cofactores.json"
)


def receptor_recipe_hash(
    source_content: str,
    *,
    chains: set[str],
    cofactors_whitelist: list[str] | None,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    site_ligand: str | None = None,
) -> str:
    """Identidad de todos los inputs que pueden cambiar el PDBQT preparado."""
    try:
        meeko_version = importlib.metadata.version("meeko")
    except importlib.metadata.PackageNotFoundError:
        meeko_version = "not-installed"
    box_center = [float(v) for v in center]
    box_size = [float(v) for v in size]
    crop = None
    if len(chains) > 1:
        from services.docking.preparer_multichain import radio_para_caja
        crop = {
            "center": box_center,
            "radius": float(radio_para_caja(tuple(box_size))),
        }
    recipe = {
        "version": RECEPTOR_RECIPE_VERSION,
        "source_sha256": hashlib.sha256(source_content.encode("utf-8")).hexdigest(),
        "chains": sorted(chains),
        "cofactors_whitelist": sorted({str(v).upper() for v in (cofactors_whitelist or [])}),
        "site_ligand_removed": site_ligand.upper() if site_ligand else None,
        "crop": crop,
        "meeko_version": meeko_version,
        "cofactor_templates_sha256": _plantillas_sha256(),
        "incomplete_sidechains": {
            "policy": "truncate_to_ala_or_gly",
            "margin_A": MARGEN_SITIO_A,
            "atoms_invented": False,
        },
        "meeko_options": {
            "add_hydrogens": True,
            "write_parameterized_json": True,
            "allow_bad_residues": True,
            "default_altloc": settings.meeko_default_altloc,
            "box_center": box_center,
            "box_size": box_size,
        },
    }
    if hidrogenos_depositados_contradictorios(source_content):
        # Sólo cuando la regla actúa: la identidad de los receptores a los que no
        # afecta -todos los que ya se preparaban- no cambia.
        recipe["contradictory_deposited_h"] = "removed"
    canonical = json.dumps(recipe, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("ascii")).hexdigest()


#: Distancia a la caja (Å) dentro de la cual un residuo o un cofactor forma parte
#: del sitio. La comparten los residuos que Meeko pierde y los cofactores sin
#: plantilla: dentro del margen se aborta; fuera, se declara.
MARGEN_SITIO_A = 6.0

def _version_de(paquete: str) -> str:
    try:
        return importlib.metadata.version(paquete)
    except importlib.metadata.PackageNotFoundError:
        return "not-installed"


def _plantillas_sha256() -> str | None:
    try:
        return hashlib.sha256(RUTA_PLANTILLAS_COFACTORES.read_bytes()).hexdigest()
    except OSError:
        return None


@lru_cache(maxsize=1)
def residuos_con_plantilla() -> frozenset[str]:
    """Residuos que Meeko parametriza sin red: los suyos y la biblioteca local.

    Meeko 0.7.1 trae los fosfo-residuos (SEP, TPO, PTR); la fase 1 los bloqueaba
    como «sin plantilla» sin serlo. Los cofactores (HEM, FAD, ADP…) salen de
    `backend/data/meeko_templates/`, generada desde el CCD con su hash.
    """
    nombres: set[str] = set()
    try:
        import meeko

        datos = json.loads((Path(meeko.__file__).parent / "data" / "residue_chem_templates.json")
                           .read_text(encoding="utf-8"))
        nombres |= set(datos.get("ambiguous", {}))
        nombres |= {clave.split("_")[0] for clave in datos.get("residue_templates", {})}
    except (ImportError, OSError, ValueError) as exc:
        log.warning("plantillas_de_meeko_ilegibles", error=str(exc))
    try:
        nombres |= set(json.loads(RUTA_PLANTILLAS_COFACTORES.read_text(encoding="utf-8"))
                       ["residue_templates"])
    except (OSError, ValueError, KeyError) as exc:
        log.warning("plantillas_de_cofactores_ilegibles", ruta=str(RUTA_PLANTILLAS_COFACTORES),
                    error=str(exc))
    return frozenset(nombres)


#: Átomos pesados de cada residuo estándar, sin OXT (sólo en el C terminal).
#: Fuente: definiciones del CCD de los 20 aminoácidos.
_PESADOS_ESPERADOS: dict[str, frozenset[str]] = {
    "ALA": frozenset({"N", "CA", "C", "O", "CB"}),
    "ARG": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD", "NE", "CZ", "NH1", "NH2"}),
    "ASN": frozenset({"N", "CA", "C", "O", "CB", "CG", "OD1", "ND2"}),
    "ASP": frozenset({"N", "CA", "C", "O", "CB", "CG", "OD1", "OD2"}),
    "CYS": frozenset({"N", "CA", "C", "O", "CB", "SG"}),
    "GLN": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD", "OE1", "NE2"}),
    "GLU": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD", "OE1", "OE2"}),
    "GLY": frozenset({"N", "CA", "C", "O"}),
    "HIS": frozenset({"N", "CA", "C", "O", "CB", "CG", "ND1", "CD2", "CE1", "NE2"}),
    "ILE": frozenset({"N", "CA", "C", "O", "CB", "CG1", "CG2", "CD1"}),
    "LEU": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD1", "CD2"}),
    "LYS": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD", "CE", "NZ"}),
    "MET": frozenset({"N", "CA", "C", "O", "CB", "CG", "SD", "CE"}),
    "PHE": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD1", "CD2", "CE1", "CE2", "CZ"}),
    "PRO": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD"}),
    "SER": frozenset({"N", "CA", "C", "O", "CB", "OG"}),
    "THR": frozenset({"N", "CA", "C", "O", "CB", "OG1", "CG2"}),
    "TRP": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD1", "CD2", "NE1", "CE2", "CE3",
                      "CZ2", "CZ3", "CH2"}),
    "TYR": frozenset({"N", "CA", "C", "O", "CB", "CG", "CD1", "CD2", "CE1", "CE2", "CZ", "OH"}),
    "VAL": frozenset({"N", "CA", "C", "O", "CB", "CG1", "CG2"}),
}

#: Lo que se conserva al truncar: esqueleto observado y, si está, el CB.
_ESQUELETO_TRUNCADO = frozenset({"N", "CA", "C", "O", "OXT", "CB"})


def truncar_cadenas_laterales_incompletas(
    pdb_text: str,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> tuple[str, list[dict[str, object]]]:
    """Trunca a ALA (o GLY sin CB) los residuos con la cadena lateral incompleta.

    Los cristales no resuelven muchas cadenas laterales expuestas (Lys, Glu,
    Arg, Gln…). Meeko no encuentra plantilla para esos residuos y los borra
    ENTEROS, cadena principal incluida: 119 de las 380 dianas del catálogo
    quedaban con residuos del sitio borrados en silencio (verificación del
    2026-09-26).

    **Por qué truncar y no reconstruir.** PDBFixer completa la cadena lateral,
    pero no es reproducible: en 5VA1 la Glu A23 cayó en rotámeros distintos en
    dos procesos (distancia mínima a otro residuo 2,40 Å frente a 4,05 Å), y con
    ella cambiaban los bytes del receptor. La receta dejaría de identificar lo
    que se acopla, que es el defecto DOCK-004. Truncar no inventa ninguna
    coordenada: conserva sólo átomos observados, es determinista por
    construcción y declara lo que pierde. Reconstruir queda abierto, y exige
    antes un generador de rotámeros reproducible y validado.

    Devuelve el texto y una fila por residuo truncado, con su distancia a la
    caja y `site_critical` si está a `MARGEN_SITIO_A` o menos.
    """
    def clave(line: str) -> tuple[str, str, str]:
        return (line[21:22].strip() or "A", line[22:26].strip(), line[26:27].strip())

    lineas = pdb_text.splitlines(keepends=True)
    residuos: dict[tuple[str, str, str], dict[str, object]] = {}
    for line in lineas:
        if not line.startswith("ATOM") or len(line) < 54:
            continue
        nombre = line[17:20].strip()
        if nombre not in _PESADOS_ESPERADOS:
            continue
        if len(line) >= 78 and line[76:78].strip() in ("H", "D"):
            continue
        fila = residuos.setdefault(clave(line), {"name": nombre, "atomos": set(), "posiciones": []})
        if fila["name"] != nombre:      # altloc con otro residuo: no se toca
            fila["name"] = None
            continue
        fila["atomos"].add(line[12:16].strip())
        try:
            fila["posiciones"].append(tuple(float(line[i:i + 8]) for i in (30, 38, 46)))
        except ValueError:
            continue

    truncados: list[dict[str, object]] = []
    a_truncar: dict[tuple[str, str, str], str] = {}
    for k, fila in sorted(residuos.items()):
        nombre = fila["name"]
        if not nombre:
            continue
        faltan = _PESADOS_ESPERADOS[nombre] - set(fila["atomos"])
        if not faltan:
            continue
        destino = "ALA" if "CB" in fila["atomos"] and nombre != "GLY" else "GLY"
        if destino == nombre:
            continue                    # a GLY sólo le falta esqueleto: lo ve Meeko
        a_truncar[k] = destino
        distancia = min((_distancia_a_caja(p, center, size) for p in fila["posiciones"]),
                        default=float("inf"))
        truncados.append({
            "chain": k[0], "residue_number": k[1], "insertion_code": k[2], "name": nombre,
            "action": f"truncado a {destino}", "atoms_missing": sorted(faltan),
            "distance_to_box_A": round(distancia, 3) if math.isfinite(distancia) else None,
            "site_critical": distancia <= MARGEN_SITIO_A,
        })
    if not a_truncar:
        return pdb_text, []
    salida = []
    for line in lineas:
        if line.startswith(("ATOM", "ANISOU")) and len(line) >= 27 and clave(line) in a_truncar:
            if line.startswith("ANISOU") or line[12:16].strip() not in _ESQUELETO_TRUNCADO:
                continue
            line = line[:17] + f"{a_truncar[clave(line)]:>3}" + line[20:]
        salida.append(line)
    return "".join(salida), truncados


#: El hidrógeno de cada nitrógeno del anillo de la His (y el deuterio, en una
#: estructura de neutrones), y el del tiol de la Cys.
_H_DEL_ANILLO_HIS = frozenset({"HD1", "HE2", "DD1", "DE2"})
_H_DEL_TIOL = frozenset({"HG", "DG"})

#: Un enlace S–S mide ≈2,05 Å: dos SG de cisteína a 2,5 Å o menos forman un puente disulfuro.
UMBRAL_PUENTE_DISULFURO_A = 2.5


def _es_hidrogeno(linea: str) -> bool:
    elemento = linea[76:78].strip().upper() if len(linea) >= 78 else ""
    if not elemento:
        elemento = linea[12:16].strip().lstrip("0123456789")[:1].upper()
    return elemento in ("H", "D")


def _clave_de_residuo(linea: str) -> str:
    return f"{linea[21:22].strip() or 'A'}:{linea[22:26].strip()}{linea[26:27].strip()}"


def hidrogenos_depositados_contradictorios(pdb_text: str) -> list[dict[str, str]]:
    """Hidrógenos depositados que contradicen la propia estructura, residuo a residuo.

    Algunos depósitos traen los hidrógenos del refinamiento: PHENIX los coloca
    sobre los átomos pesados (en 3KK6, con ocupación 0). Meeko los toma como
    datos y con ellos elige la plantilla de cada residuo, así que unos
    hidrógenos incoherentes le impiden preparar el receptor. Dos casos, medidos
    el 2026-10-11 sobre los depósitos de las 381 entradas del catálogo:

    * **His con hidrógenos y ninguno en ND1 ni NE2.** El depósito no dice si es
      HID, HIE o HIP; HIE y HID empatan y Meeko se niega («tied for fewest
      missing and excess H: HIE HID»). Sólo 3KK6 (36) y 6S1Z (1). Sólo cuenta
      una His con el anillo entero: la que no lo tiene se trunca.
    * **Cys de un puente disulfuro con su HG.** Una cisteína unida por S–S no
      tiene hidrógeno en el tiol; Meeko lee el HG como un segundo enlace entre
      los dos residuos («Expected 4 paddings … but got 0»). Sólo 3KK6 (5).

    Las dos entradas estaban fuera del catálogo disponible por esto. Devuelve
    una fila por residuo, en el orden del archivo: `residue` (`cadena:número`
    con el código de inserción), `name`, `removed` (`all_h` o `HG`) y `reason`.
    """
    nombres: dict[str, set[str]] = {}
    con_h: dict[str, bool] = {}
    tipo: dict[str, str] = {}
    azufres: dict[str, list[tuple[float, float, float]]] = {}
    for linea in pdb_text.splitlines():
        if linea.startswith("ENDMDL"):
            break
        if not linea.startswith(("ATOM", "HETATM")) or len(linea) < 54:
            continue
        residuo = linea[17:20].strip()
        if residuo not in ("HIS", "CYS"):
            continue
        clave = _clave_de_residuo(linea)
        tipo.setdefault(clave, residuo)
        nombres.setdefault(clave, set()).add(linea[12:16].strip())
        con_h[clave] = con_h.get(clave, False) or _es_hidrogeno(linea)
        if residuo == "CYS" and linea[12:16].strip() == "SG":
            try:
                azufres.setdefault(clave, []).append(tuple(float(linea[i:i + 8]) for i in (30, 38, 46)))
            except ValueError:
                pass
    filas: list[dict[str, str]] = []
    for clave, residuo in tipo.items():
        atomos = nombres[clave]
        if residuo == "HIS":
            if con_h[clave] and {"ND1", "NE2"} <= atomos and not atomos & _H_DEL_ANILLO_HIS:
                filas.append({"residue": clave, "name": "HIS", "removed": "all_h",
                              "reason": "hidrógenos depositados sin ninguno en ND1 ni NE2"})
            continue
        if not atomos & _H_DEL_TIOL:
            continue
        pareja = next((otra for otra, puntos in azufres.items() if otra != clave and any(
            math.dist(p, q) <= UMBRAL_PUENTE_DISULFURO_A for p in azufres.get(clave, []) for q in puntos)), None)
        if pareja is not None:
            filas.append({"residue": clave, "name": "CYS", "removed": "HG",
                          "reason": f"HG en una cisteína con puente disulfuro con {pareja}"})
    return filas


def retirar_hidrogenos_depositados_contradictorios(pdb_text: str) -> tuple[str, list[dict[str, str]]]:
    """Retira los hidrógenos de `hidrogenos_depositados_contradictorios`.

    De una His se retiran todos sus hidrógenos: Meeko la trata entonces como a
    cualquier His de un depósito sin hidrógenos -la mayoría del catálogo-, elige
    la plantilla HIE y los añade él. De una Cys de un puente disulfuro sólo se
    retira el HG. No se mueve ni se inventa ningún átomo pesado, el resto de los
    hidrógenos depositados se conserva, el informe de la preparación lo declara
    (`deposited_h_removed`) y Preparación sigue pidiendo revisar la protonación,
    que es por plantilla.
    """
    filas = hidrogenos_depositados_contradictorios(pdb_text)
    if not filas:
        return pdb_text, []
    quitar = {(f["residue"], f["name"]): f["removed"] for f in filas}

    def sobra(linea: str) -> bool:
        if not linea.startswith(("ATOM", "HETATM", "ANISOU")) or len(linea) < 27 or not _es_hidrogeno(linea):
            return False
        que = quitar.get((_clave_de_residuo(linea), linea[17:20].strip()))
        return que == "all_h" or (que == "HG" and linea[12:16].strip() in _H_DEL_TIOL)

    return "".join(l for l in pdb_text.splitlines(keepends=True) if not sobra(l)), filas


#: El enlace peptídico C–N mide ≈1,33 Å. Por encima de 2,0 Å entre dos residuos
#: consecutivos la cadena está rota: faltan residuos que el cristal no observó.
UMBRAL_ENLACE_PEPTIDICO_A = 2.0


def _numero_de_residuo(numero: str) -> int | None:
    try:
        return int(numero)
    except ValueError:
        return None


def _residuos_no_observados(fuente: str) -> dict[str, list[int]]:
    """`REMARK 465` de la fuente: número de cada residuo que el depósito declara ausente.

    Formato `REMARK 465   [M] RES C SSSEQI`; las líneas de cabecera del bloque
    no terminan en un número y se ignoran.
    """
    ausentes: dict[str, list[int]] = {}
    for line in fuente.splitlines():
        if not line.startswith("REMARK 465"):
            continue
        partes = line.split()
        if len(partes) < 5:
            continue
        cadena, numero = partes[-2], _numero_de_residuo(partes[-1].rstrip("ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
        if numero is None or len(cadena) != 1 or len(partes[-3]) > 3:
            continue
        ausentes.setdefault(cadena, []).append(numero)
    return ausentes


def huecos_del_esqueleto(
    contenido: str,
    fuente: str,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> list[dict[str, object]]:
    """Cortes físicos del esqueleto en las cadenas del receptor, con su distancia a la caja.

    Un salto de numeración no prueba un hueco —hay inserciones y numeraciones por
    dominio—; la distancia C(i)–N(i+1) sí. Se mide ANTES de recortar el receptor
    al bolsillo, que abriría cortes artificiales. Los residuos modificados que el
    PDB escribe como HETATM (SEP, TPO, MSE…) cuentan como parte de la cadena si
    tienen N, CA y C. El orden es el del archivo, que es el de la secuencia: la
    numeración no sirve para ordenar (1KLI deposita 184A antes de 184, 1M6D numera
    152B detrás de 156A y los GPCR con una proteína de fusión la numeran 1001+ en
    mitad de la cadena). Sólo los HETATM escritos detrás del último ATOM de la
    cadena se recolocan por número: hay depósitos que los escriben al final.
    """
    residuos: dict[str, dict[tuple[int, str], dict[str, object]]] = {}
    for line in contenido.splitlines():
        if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
            continue
        if line[16] not in (" ", "A"):
            continue
        numero = _numero_de_residuo(line[22:26].strip())
        if numero is None:
            continue
        cadena = line[21:22].strip() or "A"
        clave = (numero, line[26:27].strip())
        fila = residuos.setdefault(cadena, {}).setdefault(
            clave, {"name": line[17:20].strip(), "hetatm": line.startswith("HETATM"),
                    "atomos": {}, "posiciones": []},
        )
        xyz = tuple(float(line[i:i + 8]) for i in (30, 38, 46))
        fila["atomos"].setdefault(line[12:16].strip(), xyz)
        fila["posiciones"].append(xyz)

    ausentes = _residuos_no_observados(fuente)
    huecos: list[dict[str, object]] = []
    for cadena, por_clave in residuos.items():
        filas = [(clave, fila) for clave, fila in por_clave.items()
                 if not fila["hetatm"] or {"N", "CA", "C"} <= set(fila["atomos"])]
        # El orden del polímero es el del archivo: el de la secuencia, también con códigos de inserción o
        # numeraciones que no crecen (1M6D numera 152B después de 156A, con C–N de 1,33 Å en todo el tramo).
        # Sólo los residuos modificados escritos como HETATM detrás del último ATOM de la cadena se
        # recolocan por número.
        ultimo_atom = max((i for i, (_, fila) in enumerate(filas) if not fila["hetatm"]), default=-1)
        cadena_polimero = filas[:ultimo_atom + 1]
        for clave, fila in filas[ultimo_atom + 1:]:
            sitio = next((i for i, (otra, _) in enumerate(cadena_polimero) if otra[0] > clave[0]),
                         len(cadena_polimero))
            cadena_polimero.insert(sitio, (clave, fila))
        for (clave_a, a), (clave_b, b) in zip(cadena_polimero, cadena_polimero[1:]):
            c, n = a["atomos"].get("C"), b["atomos"].get("N")
            if c is None or n is None:
                continue
            enlace = math.dist(c, n)
            if enlace <= UMBRAL_ENLACE_PEPTIDICO_A:
                continue
            distancia = min(_distancia_a_caja(p, center, size)
                            for p in a["posiciones"] + b["posiciones"])
            declarados = None
            if cadena in ausentes:
                declarados = sum(1 for x in ausentes[cadena] if clave_a[0] < x < clave_b[0])
            huecos.append({
                "chain": cadena,
                "after": f"{a['name']} {clave_a[0]}{clave_a[1]}",
                "before": f"{b['name']} {clave_b[0]}{clave_b[1]}",
                "c_n_distance_A": round(enlace, 2),
                "missing_declared": declarados,
                "distance_to_box_A": round(distancia, 3),
                "site_critical": distancia <= MARGEN_SITIO_A,
            })
    return huecos


def _distancia_a_caja(
    pos: tuple[float, float, float],
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> float:
    """Distancia euclídea de un punto a la caja; 0 si está dentro."""
    return math.dist(
        tuple(max(abs(pos[i] - float(center[i])) - float(size[i]) / 2, 0.0) for i in range(3)),
        (0.0, 0.0, 0.0),
    )


def cofactores_sin_plantilla(
    raw_content: str,
    *,
    cadenas: set[str],
    site_ligand: str | None,
    cofactors_whitelist: list[str] | None,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    """Cofactores y residuos modificados que Meeko no sabe parametrizar offline.

    Un residuo con plantilla (de Meeko o de la biblioteca local, ver
    :func:`residuos_con_plantilla`) no cuenta. Devuelve ``(en_el_sitio,
    fuera_del_sitio)``: una fila por instancia (cadena, número, inserción) con
    su distancia mínima a la caja. ``prepare_target`` aborta si ``en_el_sitio``
    no está vacío y retira ``fuera_del_sitio`` con
    :func:`retirar_cofactores_fuera_del_sitio`. El inventario de
    disponibilidad del catálogo usa esta misma función.
    """
    con_plantilla = residuos_con_plantilla()
    instancias: dict[tuple[str, str, str, str], list[tuple[float, float, float]]] = {}
    for line in raw_content.splitlines():
        if not line.startswith("HETATM") or len(line) < 54:
            continue
        resname = line[17:20].strip()
        if ((line[21:22].strip() or "A") not in cadenas
                or resname == site_ligand
                or resname in _METAL_COFACTORS
                or resname == "MSE"
                or resname in con_plantilla
                or not (resname in _STANDARD_RESIDUES or resname in (cofactors_whitelist or []))):
            continue
        try:
            pos = tuple(float(line[i:i + 8]) for i in (30, 38, 46))
        except ValueError:
            continue
        key = (line[21:22].strip() or "A", line[22:26].strip(), line[26:27].strip(), resname)
        instancias.setdefault(key, []).append(pos)
    en_el_sitio, fuera_del_sitio = [], []
    for (cadena, numero, insercion, resname), posiciones in sorted(instancias.items()):
        distancia = min(_distancia_a_caja(p, center, size) for p in posiciones)
        fila: dict[str, object] = {
            "chain": cadena, "residue_number": numero, "insertion_code": insercion,
            "name": resname, "distance_to_box_A": round(distancia, 3),
        }
        if distancia <= MARGEN_SITIO_A:
            en_el_sitio.append(fila)
        else:
            fila["action"] = "retirado"
            fuera_del_sitio.append(fila)
    return en_el_sitio, fuera_del_sitio


def retirar_cofactores_fuera_del_sitio(
    raw_content: str, fuera_del_sitio: list[dict[str, object]],
) -> str:
    """Retira cada instancia sin plantilla lejana del sitio (declarada por el llamador)."""
    objetivo = {
        (str(f["chain"]), str(f["residue_number"]), str(f["insertion_code"]), str(f["name"]))
        for f in fuera_del_sitio
    }
    salida = []
    for line in raw_content.splitlines(keepends=True):
        if line.startswith(("HETATM", "ANISOU")) and len(line) >= 27:
            key = (line[21:22].strip() or "A", line[22:26].strip(),
                   line[26:27].strip(), line[17:20].strip())
            if key in objetivo:
                continue
        salida.append(line)
    return "".join(salida)


def _residuos_eliminados(
    input_pdb: str,
    output_pdbqt: str,
    *,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
) -> list[dict[str, object]]:
    """Compara residuos reales de entrada y salida; stderr solo es diagnóstico."""
    input_residues: dict[tuple[str, str, str], dict[str, object]] = {}
    output_keys: set[tuple[str, str, str]] = set()
    for content, receiving_input in ((input_pdb, True), (output_pdbqt, False)):
        for line in content.splitlines():
            if not line.startswith(("ATOM", "HETATM")) or len(line) < 54:
                continue
            key = (line[21:22].strip() or "A", line[22:26].strip(), line[26:27])
            if not receiving_input:
                output_keys.add(key)
                continue
            record = input_residues.setdefault(
                key, {"chain": key[0], "residue_number": key[1],
                      "insertion_code": key[2].strip(),
                      "name": line[17:20].strip(), "positions": []}
            )
            try:
                record["positions"].append(tuple(float(line[i:i + 8])
                                                 for i in (30, 38, 46)))
            except ValueError:
                continue
    removed = []
    for key, record in input_residues.items():
        if key in output_keys:
            continue
        positions = record.pop("positions")
        distance = min((_distancia_a_caja(pos, center, size) for pos in positions),
                       default=float("inf"))
        record["distance_to_box_A"] = round(distance, 3) if math.isfinite(distance) else None
        record["site_critical"] = distance <= MARGEN_SITIO_A
        removed.append(record)
    return sorted(removed, key=lambda row: (str(row["chain"]), str(row["residue_number"])))


def receptor_source_path_no_network(pdb_id: str) -> Path | None:
    """Misma prioridad de fuente que prepare_target, sin descarga de red."""
    pdb_id = pdb_id.upper()
    raw = path_for(StoragePath.target_raw(pdb_id))
    if raw.exists():
        return raw
    perfil = distinto_del_automatico(pdb_id)
    if perfil is not None and perfil["modo"] == MODO_PDBQT:
        # La copia en PDB de un PDBQT sin origen se reconstruye desde el propio PDBQT: ofrecerla como
        # «fuente» haría pasar la ausencia de origen por una auditoría sin diferencias.
        return None
    shared = Path(get_target_pdb_path(pdb_id))
    if shared.exists():
        return shared
    from services.semilla_estructuras import sembrar_una
    return sembrar_una(pdb_id)


def _meeko_report_path(prepared_path: str) -> str:
    if not prepared_path.endswith(".pdbqt"):
        raise ValueError("La ruta preparada debe acabar en .pdbqt")
    return prepared_path[:-6] + ".report.json"


async def prepare_target(
    pdb_id: str,
    chain_id: str,
    center: tuple[float, float, float],
    size: tuple[float, float, float],
    force_reprepare: bool = False,
    cofactors_whitelist: list[str] | None = None,
    site_chains: list[str] | None = None,
    site_ligand: str | None = None,
) -> str:
    """
    Prepara un receptor para Vina y lo guarda en el almacenamiento local.

    Args:
        chain_id: la cadena que el catálogo declara. Sigue mandando cuando el
            sitio lo forma una sola.
        site_chains: las cadenas que FORMAN el sitio, medidas sobre el PDB del
            RCSB (`curated_targets.json:site_chains`). Con dos o más se prepara
            en **modo multicadena**: se conservan todas y después se recorta al
            sitio. Sin esto, `preparer` conservaría sólo `chain_id` y el ligando
            acoplaría contra media cavidad — el modo de fallo C del doc 71, con
            la proteasa del VIH como caso de libro.

    **El modo se DERIVA de `site_chains`; no hay un interruptor que ponga nadie.**
    Una política congelada en la tabla obligaría a reanotar 385 filas el día que
    cambie el umbral, y nadie sabría con qué criterio se puso cada una.

    Retorna la ruta lógica del archivo `.pdbqt` (resuelve a disco bajo
    settings.local_data_dir).
    """
    pdb_id = pdb_id.upper()

    # Un receptor propio que la persona subió ya preparado no usa la receta del
    # catálogo: se evalúa lo que trae el archivo. El catálogo no tiene perfil
    # (`distinto_del_automatico` devuelve None sin tocar el disco para él), así
    # que esta rama nunca cambia su preparación.
    perfil_propio = distinto_del_automatico(pdb_id)
    if perfil_propio is not None:
        if perfil_propio["modo"] == MODO_PDBQT:
            from services.docking.preparer_propio import preparar_pdbqt
            return await preparar_pdbqt(pdb_id, perfil_propio, center=center, size=size)
        if perfil_propio["modo"] == MODO_RESPETAR:
            from services.docking.preparer_respetando import preparar_respetando
            return await preparar_respetando(
                pdb_id, perfil_propio, chain_id=chain_id, center=center, size=size,
                site_chains=site_chains,
            )

    site_ligand = site_ligand or ligando_del_sitio(pdb_id)

    # Las cadenas a conservar. `site_chains` con una sola —o ausente— deja el
    # comportamiento histórico intacto, byte a byte.
    cadenas_del_sitio = [c.strip() for c in (site_chains or []) if c and c.strip()]
    multicadena = len(set(cadenas_del_sitio)) > 1
    cadenas = set(cadenas_del_sitio) if multicadena else {chain_id.strip()}
    raw_path = StoragePath.target_raw(pdb_id)
    if tuple(float(v) for v in center) == (0.0, 0.0, 0.0):
        center, size = resolve_effective_docking_box(
            pdb_id=pdb_id, chain_id=chain_id, center=center, size=size,
            site_chains=site_chains,
        )

    # La copia que consume el rescoring. `get_target_pdb_path` puede resolverla
    # al directorio del programa -de solo lectura en una instalacion-, asi que
    # la que este modulo escribe es SIEMPRE la del almacenamiento del usuario.
    # En produccion son la misma ruta: el bundle viaja en gzip y las dos ramas
    # anteriores de esa funcion no encuentran nada.
    shared_pdb_path = Path(get_target_pdb_path(pdb_id))
    compartido_local = Path(settings.local_data_dir) / "targets" / f"{pdb_id}.pdb"
    # La copia del rescoring es SIEMPRE la nuestra, aunque `data/target_library` adelante otra. Aquella es el
    # depósito entero, con el ligando del cristal y las aguas: el filtro de poses de Model A contaba sus átomos
    # como choques y rechazaba las nueve poses, y el selector de pose calculaba sus rasgos contra un sitio
    # ocupado. Sólo en el árbol de desarrollo, que es donde se generan los paquetes de los experimentos
    # (FEP-06-PRE, 2026-10-24: 1BN1, 1HSG, 6HW5 y 6SXC).
    cadenas_compartidas = (
        prepared_receptor_chains(compartido_local.read_text(encoding="utf-8", errors="replace"))
        if compartido_local.exists()
        else set()
    )
    # Pendiente = falta, o le falta una cadena del sitio.
    copia_pendiente = not compartido_local.exists() or not cadenas <= cadenas_compartidas

    # ── El origen: el crudo depositado, y su unidad biologica ───────────────
    #
    # Un PDB deposita la unidad ASIMETRICA. Cuando el ensamblaje tiene simetria
    # interna que coincide con la del cristal, eso es solo una fraccion del
    # receptor y el resto se reconstruye con las matrices BIOMT del REMARK 350.
    #
    # Medido sobre el catalogo: 31 objetivos tenian atomos que faltaban DENTRO
    # de su caja de docking, y diez superaban el 40%. NavAb (5VB8) llegaba al
    # 80,5%: la caja apuntaba al eje del poro y tres cuartas partes de su pared
    # no existian en el archivo.
    #
    # EL ORIGEN ES SIEMPRE EL CRUDO DEPOSITADO cuando existe -el instalador lo
    # siembra para los 380 objetivos-. La copia compartida esta filtrada por
    # cadena y NO conserva los REMARK: leerla como origen borraba el ensamblaje,
    # y con el las cadenas que solo existen dentro de el. En esta maquina el
    # defecto no se veia porque `data/target_library` -que NO viaja en el
    # instalador- adelantaba una estructura completa; en una instalacion limpia,
    # 5VA1 preparaba la cadena A sola con el sitio declarado en A+B.
    from services.semilla_estructuras import sembrar_una

    if await exists(raw_path):
        origen = await read_text(raw_path)
    elif shared_pdb_path.exists():
        # Biblioteca offline precargada: no hay crudo depositado del que partir.
        origen = shared_pdb_path.read_text(encoding="utf-8", errors="replace")
    elif sembrar_una(pdb_id) is not None:
        # La estructura viaja en el instalador y la siembra del arranque -que
        # copia las 407 en un hilo de fondo- aun no habia llegado a ella. Ir al
        # RCSB aqui seria pedir RED para un receptor que ya esta en el disco.
        origen = await read_text(raw_path)
    else:
        origen = await download_pdb_from_rcsb(pdb_id)
        await write_text(raw_path, origen)

    recipe_hash = receptor_recipe_hash(
        origen,
        chains=cadenas,
        cofactors_whitelist=cofactors_whitelist,
        center=center,
        size=size,
        site_ligand=site_ligand,
    )
    prepared_path = StoragePath.target_prepared(pdb_id, recipe_hash)

    # ── El camino rapido ────────────────────────────────────────────────────
    #
    # El hash cubre la fuente y la receta antes de consultar el artefacto.
    if (not force_reprepare and not copia_pendiente
            and await exists(prepared_path) and await exists(_meeko_report_path(prepared_path))):
        prepared_content = await read_text(prepared_path)
        if prepared_receptor_matches_chain(prepared_content, cadenas):
            return prepared_path
        log.warning(
            "prepared_receptor_chain_mismatch",
            pdb_id=pdb_id,
            requested_chain=sorted(cadenas),
            cached_chains=sorted(prepared_receptor_chains(prepared_content)),
            action="reprepare",
        )

    # Va ANTES del filtro de cadena a proposito: las copias generadas traen
    # identificadores nuevos y `site_chains` -que se mide sobre el mismo
    # ensamblaje- ya los nombra. Cuando no hay nada que generar la funcion
    # devuelve la entrada intacta, que es el caso de 341 de los 380.
    from services.chemistry.ensamblaje_biologico import generar_unidad_biologica

    unidad_biologica = generar_unidad_biologica(origen, pdb_id=pdb_id)
    raw_content = unidad_biologica.pdb
    # El diff de heteroátomos parte de aquí, antes de retirar nada.
    ensamblaje = raw_content

    # Sin plantilla local validada, Meeko intenta consultar CCD en la red.
    # Dentro del margen del sitio la preparación se abstiene: quitar o inventar
    # el cofactor cambiaría la química de la cavidad. Fuera del margen se aplica
    # la misma regla que a los residuos que pierde Meeko: se declara y se sigue
    # (el FMN de la flavodoxina fusionada a CB1 en 5TGZ está a 30 Å del sitio).
    # La primera vez, `residuos_con_plantilla` importa meeko (≈1 s, más con el disco frío): se calienta en un hilo
    # para que ese import no congele el bucle de eventos (2026-10-10). Después es una caché.
    await asyncio.to_thread(residuos_con_plantilla)
    cofactores_en_sitio, cofactores_fuera = cofactores_sin_plantilla(
        raw_content, cadenas=cadenas, site_ligand=site_ligand,
        cofactors_whitelist=cofactors_whitelist, center=center, size=size,
    )
    if cofactores_en_sitio:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="cofactor_template_missing",
            detail=(
                "No hay plantilla Meeko local validada para cofactores a "
                f"{MARGEN_SITIO_A:g} Å o menos de la caja: "
                + ", ".join(
                    f"{f['name']} {f['chain']}{f['residue_number']} ({f['distance_to_box_A']} Å)"
                    for f in cofactores_en_sitio
                )
                + ". Se detiene antes de una descarga o de eliminar el cofactor."
            ),
        )
    if cofactores_fuera:
        raw_content = retirar_cofactores_fuera_del_sitio(raw_content, cofactores_fuera)
        log.warning("cofactores_fuera_del_sitio", pdb_id=pdb_id, cofactores=cofactores_fuera)

    # --- Asegurar PDB en volumen compartido para Rescoring ---
    #
    # Se escribe DESDE el ensamblaje, no desde el archivo depositado: si el
    # rescoring puntuara sobre un receptor distinto del que acopla, la segunda
    # opinion no seria una segunda opinion. Y una copia anterior a la que le
    # falte una cadena del sitio se reescribe: es de antes de generar la unidad
    # biologica y describe media cavidad.
    if copia_pendiente:
        log.info(
            "asegurando_pdb_para_rescoring",
            pdb_id=pdb_id,
            existia=shared_pdb_path.exists(),
            cadenas_previas=sorted(cadenas_compartidas),
            cadenas_pedidas=sorted(cadenas),
        )
        compartido_local.parent.mkdir(parents=True, exist_ok=True)
        compartido = _filter_pdb_content(
            raw_content,
            chain_id=cadenas,
            keep_hetatm=True,
            cofactors_whitelist=cofactors_whitelist,
            site_ligand=site_ligand,
        )
        # El rescoring puntúa el mismo receptor que se acopla, con el mismo truncado.
        compartido = truncar_cadenas_laterales_incompletas(compartido, center, size)[0]
        compartido = retirar_hidrogenos_depositados_contradictorios(compartido)[0]
        compartido_local.write_text(compartido, encoding="utf-8")
        log.info("pdb_persisted_for_rescoring", path=str(compartido_local))

    prepare_receptor_cmd = _resolve_executable(settings.meeko_prepare_receptor_path)
    if not prepare_receptor_cmd:
        raise ProteinPreparationError(
            pdb_id=pdb_id,
            step="prepare_receptor_executable",
            detail=(
                "No se encontró 'mk_prepare_receptor.py'. Instala Meeko o provee "
                "la ruta correcta en MEEKO_PREPARE_RECEPTOR_PATH. Sin esta herramienta "
                "no es científicamente defendible preparar el receptor para Vina."
            ),
        )

    try:
        filtered_content = _filter_pdb_content(
            raw_content,
            cadenas,
            keep_hetatm=True,  # v1.8: Conservar cofactores (metales, grupos prostéticos) para docking realista
            cofactors_whitelist=cofactors_whitelist,
            site_ligand=site_ligand,
        )
        # Antes del recorte: se decide sobre la cadena entera, se recorta después.
        filtered_content, cadenas_truncadas = truncar_cadenas_laterales_incompletas(
            filtered_content, center, size)
        if cadenas_truncadas:
            log.info("cadenas_laterales_truncadas", pdb_id=pdb_id, total=len(cadenas_truncadas),
                     en_el_sitio=sum(1 for f in cadenas_truncadas if f["site_critical"]))
        # Con ellos Meeko no puede elegir la plantilla y no prepara el receptor (3KK6, 6S1Z).
        filtered_content, h_contradictorios = retirar_hidrogenos_depositados_contradictorios(filtered_content)
        if h_contradictorios:
            log.info("hidrogenos_depositados_contradictorios", pdb_id=pdb_id,
                     residuos=[f"{f['residue']} {f['name']}" for f in h_contradictorios])
        # Huecos del esqueleto sobre las cadenas enteras: después del recorte al
        # bolsillo cada corte del recorte parecería un residuo ausente.
        huecos = huecos_del_esqueleto(filtered_content, raw_content, center, size)
        if huecos:
            log.info("huecos_del_esqueleto", pdb_id=pdb_id, total=len(huecos),
                     en_el_sitio=sum(1 for h in huecos if h["site_critical"]))
        if multicadena:
            # El recorte al sitio NO es opcional aquí: conservar los oligómeros
            # enteros reintroduciría los receptores de 5 y 10 MB que la v1.6
            # eliminó. `trim_to_pocket` es agnóstico a la cadena y nunca corta a
            # mitad de residuo, que son las dos propiedades que hacen falta.
            filtered_content = _recortar_al_sitio(
                filtered_content, pdb_id=pdb_id, center=center, size=size,
                cadenas=sorted(cadenas),
            )
            # Que falte una cadena del sitio NO puede seguir adelante. El
            # receptor quedaria con media cavidad y Vina devolveria una
            # afinidad igualmente: es el modo de fallo C del doc 71, y no
            # dispara ninguna alarma porque el numero sale con la misma cara
            # que uno bueno. Antes esto solo se veia en una linea de log.
            conservadas = prepared_receptor_chains(filtered_content)
            if conservadas != cadenas:
                raise ProteinPreparationError(
                    pdb_id=pdb_id,
                    step="site_chains_missing",
                    detail=(
                        f"El sitio se forma entre {sorted(cadenas)} y el receptor "
                        f"preparado solo contendria {sorted(conservadas)}. Se detiene "
                        "antes de acoplar contra media cavidad."
                    ),
                )
    except ProteinPreparationError as e:
        e.pdb_id = pdb_id
        raise

    # Lo que la preparación retiró del ensamblaje, con la semántica del
    # preflight. Sólo existe si el receptor se prepara aquí: un informe en
    # caché anterior a este campo no lo tiene, y el dossier lo declara
    # NO_EVALUADO en vez de reconstruirlo.
    from services.docking.preflight import diff_de_especies_de_la_corrida

    species_diff = diff_de_especies_de_la_corrida(
        ensamblaje, filtered_content, cadenas="+".join(sorted(cadenas)),
        center=center, size=size, site_ligand=site_ligand,
    )

    Path(settings.vina_temp_dir).mkdir(parents=True, exist_ok=True)

    # `ignore_cleanup_errors`: en Windows no se puede borrar un archivo que
    # alguien tenga abierto, y aqui dentro corren procesos hijos -Meeko, Vina,
    # Open Babel- mas el antivirus escaneando lo recien escrito. Sin esto, la
    # limpieza puede levantar PermissionError DESPUES de que el trabajo haya
    # terminado bien, y tirar una corrida completa por no poder borrar un
    # temporal. Dejar un archivo suelto es mucho mejor que perder el resultado.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True, dir=settings.vina_temp_dir) as tmp_dir:
        tmp_dir_path = Path(tmp_dir)
        input_pdb = tmp_dir_path / f"{pdb_id}_{chain_id}.pdb"
        output_basename = tmp_dir_path / f"{pdb_id}_{chain_id}_prepared"

        input_pdb.write_text(filtered_content, encoding="utf-8")

        center_x, center_y, center_z = center
        size_x, size_y, size_z = size


        # Usar exactamente el intérprete del backend instalado por el launcher.
        conda_python = sys.executable
        command = [
            conda_python,
            "-m", "meeko.cli.mk_prepare_receptor",
            "--read_pdb", str(input_pdb),
            "-o", str(output_basename),
            "-p",
            "-j",
            "-v",
            "-a",
            "--default_altloc", settings.meeko_default_altloc,
            "--box_size", str(size_x), str(size_y), str(size_z),
            "--box_center", str(center_x), str(center_y), str(center_z),
        ]
        if RUTA_PLANTILLAS_COFACTORES.is_file():
            # Sin esto Meeko buscaría en la red la definición de cada cofactor.
            command += ["--add_templates", str(RUTA_PLANTILLAS_COFACTORES)]

        log.debug(
            "Invocando mk_prepare_receptor.py",
            command=command,
            input_pdb=str(input_pdb),
            output_basename=str(output_basename),
            cwd=str(tmp_dir_path),
        )

        process = await asyncio.create_subprocess_exec(
            *command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=BANDERAS_SIN_VENTANA,
            cwd=str(tmp_dir_path),
        )
        stdout, stderr = await communicate_managed(process, timeout=600.0)

        # ── v1.8.1: Degradación por glicanos / residuos no-templated ────────
        # Glicoproteínas (5NN5: NAG/FUC/MAN/BMA; 6MEO, 7CM4) rompen Meeko con
        # "Template generation failed for unknown residues". La recomendación
        # oficial de Meeko es --delete_residues para ignorarlos. Si la primera
        # pasada falla por residuos desconocidos, reintentamos eliminándolos
        # en vez de abortar la evaluación con un error crudo.
        if process.returncode != 0:
            stderr_txt = stderr.decode("utf-8", errors="replace")
            stdout_txt = stdout.decode("utf-8", errors="replace")
            # ⚠️ Meeko escribe el error FATAL ("Error: Creation of data structure
            # failed. Details: Requested altlocs not found...") en STDOUT, y los
            # warnings de templates en STDERR. Debemos revisar AMBOS para
            # detectar los casos de glicanos/altlocs/Se.
            combined = stderr_txt + "\n" + stdout_txt
            # Glicanos comunes que Meeko no parametriza y que NUNCA deben
            # estar en el receptor (azúcares de superficie, no del sitio activo).
            # Parsear residuos problemáticos del stderr/stdout (altlocs, unknown templates)
            problematic: list[str] = []
            import re as _re
            for m in _re.finditer(r"(['\"])([A-Za-z]):(\d+)\1", combined):
                chain, seq = m.group(2), m.group(3)
                res_id = f"{chain}:{seq}"
                if res_id not in problematic:
                    problematic.append(res_id)

            if any(m in combined for m in ("unknown residues", "Template generation failed",
                                              "doesn't have an implemented covalent radius",
                                              "Requested altlocs not found")):
                log.warning(
                    "mk_prepare_receptor_fallback_delete_residues",
                    pdb_id=pdb_id,
                    reason="glycan_or_altloc_or_unusual_residue",
                    detail=combined[-400:],
                    problematic=problematic[:20],
                )
                # Nunca borrar aminoácidos estándar ni cofactores declarados.
                # Sólo se permiten HETATM extraños fuera de la lista blanca.
                names_by_id = {
                    f"{line[21:22].strip() or 'A'}:{line[22:26].strip()}": line[17:20].strip()
                    for line in filtered_content.splitlines()
                    if line.startswith(("ATOM", "HETATM"))
                }
                deletable = [
                    residue for residue in problematic
                    if names_by_id.get(residue) not in _AMINO_ACIDS_AND_VARIANTS
                    and names_by_id.get(residue) not in (cofactors_whitelist or [])
                    and names_by_id.get(residue) not in ORGANIC_COFACTORS_KEPT
                ]
                if not deletable:
                    raise ProteinPreparationError(
                        pdb_id=pdb_id,
                        step="meeko_residue_not_deletable",
                        detail=("Meeko no preparó el receptor; sus residuos problemáticos "
                                f"{problematic} son proteína o cofactores declarados. "
                                "Se detiene sin borrar el sitio."),
                    )
                retry_command = [a for a in command if a != "-a"]
                retry_command += ["--delete_residues", ",".join(deletable[:30])]
                try:
                    process2 = await asyncio.create_subprocess_exec(
                        *retry_command,
                        stdout=asyncio.subprocess.PIPE,
                        stderr=asyncio.subprocess.PIPE,
                        creationflags=BANDERAS_SIN_VENTANA,
                        cwd=str(tmp_dir_path),
                    )
                    stdout2, stderr2 = await communicate_managed(process2, timeout=600.0)
                except Exception as retry_err:
                    log.error("mk_prepare_receptor_retry_spawn_failed", pdb_id=pdb_id, error=str(retry_err))
                    stdout2, stderr2 = b"", b""
                    process2 = None

                if process2 is not None and process2.returncode == 0:
                    log.info("receptor preparado con degradación por glicanos", pdb_id=pdb_id, chain="+".join(sorted(cadenas)))
                    stdout, stderr = stdout2, stderr2
                    process = process2
                else:
                    stderr_txt2 = (stderr2 or b"").decode("utf-8", errors="replace")
                    stdout_txt2 = (stdout2 or b"").decode("utf-8", errors="replace")
                    log.error(
                        "mk_prepare_receptor_retry_tambien_fallo",
                        pdb_id=pdb_id,
                        stderr=stderr_txt2[-300:],
                        stdout=stdout_txt2[-300:],
                    )
                    raise ProteinPreparationError(
                        pdb_id=pdb_id,
                        step="mk_prepare_receptor_glycan_fallback",
                        detail=f"STDERR(1): {stderr_txt[-400:]}\nSTDOUT(1): {stdout_txt[-400:]}\nSTDERR(2): {stderr_txt2[-400:]}\nSTDOUT(2): {stdout_txt2[-400:]}\nCMD: {' '.join(command)}",
                    )

        if process.returncode != 0:
            log.error(
                "mk_prepare_receptor.py falló",
                returncode=process.returncode,
                stderr=stderr.decode("utf-8", errors="replace"),
                stdout=stdout.decode("utf-8", errors="replace"),
                command=command,
            )
            raise ProteinPreparationError(
                pdb_id=pdb_id,
                step="mk_prepare_receptor",
                detail=f"STDERR: {stderr.decode('utf-8', errors='replace')}\nSTDOUT: {stdout.decode('utf-8', errors='replace')}\nCMD: {' '.join(command)}",
            )

        output_pdbqt = Path(f"{output_basename}.pdbqt")
        if not output_pdbqt.exists():
            raise ProteinPreparationError(
                pdb_id=pdb_id,
                step="mk_prepare_receptor_output",
                detail="La preparación terminó sin generar el archivo receptor .pdbqt esperado.",
            )

        content = output_pdbqt.read_text(encoding="utf-8", errors="replace")
        is_valid, validation_error = validate_pdbqt_content(content)
        if not is_valid:
            raise ProteinPreparationError(
                pdb_id=pdb_id,
                step="validate_pdbqt",
                detail=validation_error,
            )

        # --- Validación de calidad del PDBQT resultante ---
        pdbqt_atom_count = sum(1 for l in content.splitlines() if l.startswith(("ATOM", "HETATM")))
        pdbqt_has_charges = any(
            len(l) >= 77 and l[70:77].strip() not in ("", "0.000")
            for l in content.splitlines()
            if l.startswith(("ATOM", "HETATM"))
        )

        if pdbqt_atom_count < 500:
            log.warning(
                "PDBQT tiene pocos átomos — puede indicar preparación incompleta",
                pdb_id=pdb_id,
                atom_count=pdbqt_atom_count,
                expected_min=2000,
            )

        log.info(
            "receptor PDBQT validado",
            pdb_id=pdb_id,
            chain="+".join(sorted(cadenas)),
            pdbqt_atoms=pdbqt_atom_count,
            has_gasteiger_charges=pdbqt_has_charges,
        )

        removed = _residuos_eliminados(
            filtered_content, content, center=center, size=size,
        )
        critical = [row for row in removed if row["site_critical"]]
        if critical:
            raise ProteinPreparationError(
                pdb_id=pdb_id,
                step="receptor_site_residues_missing",
                detail=(
                    "Meeko eliminó residuos a 6 Å o menos de la caja: "
                    + json.dumps(critical, ensure_ascii=False)
                    + ". No se ejecuta docking contra un sitio incompleto."
                ),
            )
        # El PDBQT conserva el nombre de entrada HIS aunque Meeko haya
        # seleccionado HIE/HID/HIP. El JSON parametrizado es la única fuente
        # local exacta de la plantilla asignada a cada residuo.
        parameterized_path = Path(f"{output_basename}.json")
        if not parameterized_path.is_file():
            raise ProteinPreparationError(
                pdb_id=pdb_id, step="meeko_parameterized_json_missing",
                detail="Meeko no escribió el JSON de plantillas del receptor.",
            )
        parameterized_bytes = parameterized_path.read_bytes()
        try:
            monomers = json.loads(parameterized_bytes)["monomers"]
            protonation_templates = {
                resid: {"input_resname": row["input_resname"],
                        "template": row["residue_template_key"]}
                for resid, row in monomers.items()
                if row.get("input_resname") in {
                    "HIS", "HID", "HIE", "HIP", "ASP", "ASH", "GLU", "GLH",
                    "CYS", "CYX", "LYS", "TYR", "ARG",
                }
            }
        except (ValueError, KeyError, TypeError) as exc:
            raise ProteinPreparationError(
                pdb_id=pdb_id, step="meeko_parameterized_json_invalid",
                detail=f"No se pudieron leer las plantillas elegidas por Meeko: {exc}",
            ) from exc
        report = {
            "species_diff": species_diff,
            "meeko_parameterized_json_sha256": hashlib.sha256(parameterized_bytes).hexdigest(),
            "protonation_templates": protonation_templates,
            "protonation_method": "Meeko 0.7.1; asignación por plantilla, sin pH experimental declarado",
            "recipe_hash": recipe_hash,
            "receptor_sha256": hashlib.sha256(output_pdbqt.read_bytes()).hexdigest(),
            "removed_residues": removed,
            "truncated_sidechains": cadenas_truncadas,
            "backbone_gaps": huecos,
            "cofactor_templates_sha256": _plantillas_sha256(),
            "cofactors_outside_site": cofactores_fuera,
            "meeko_reported_residues": sorted(set(
                f"{m.group(2)}:{m.group(3)}"
                for m in re.finditer(
                    r"(['\"])([A-Za-z]):(\d+)\1",
                    (stderr + stdout).decode("utf-8", errors="replace"),
                )
            )),
        }
        if h_contradictorios:
            # Sólo cuando la regla actuó: el informe de los demás receptores no cambia.
            report["deposited_h_removed"] = h_contradictorios
        if unidad_biologica.generado:
            # Igual: sólo los receptores con cadenas generadas por simetría (6SXC, NavAb…) llevan el campo.
            report["biological_assembly"] = {
                "biomolecule": 1,
                "operators": unidad_biologica.operadores,
                "source_chains": list(unidad_biologica.cadenas_originales),
                "generated_chains": [
                    {"chain": nueva, "from_chain": origen_c, "biomt_operator": operador}
                    for nueva, origen_c, operador in unidad_biologica.generadas
                ],
            }
        # Un receptor propio añade cómo llegó (formato, conversión, confianza del
        # modelo); para el catálogo `extras_del_informe` es {} y el informe no cambia.
        report.update(extras_del_informe(pdb_id, texto=raw_content, center=center, size=size))
        await write_text(_meeko_report_path(prepared_path), json.dumps(report, sort_keys=True))
        await write_file(output_pdbqt, prepared_path)

    log.info("receptor preparado para Vina", pdb_id=pdb_id, chain="+".join(sorted(cadenas)),
             multicadena=multicadena, path=prepared_path)
    return prepared_path


# ── Alias públicos para inspección (preflight) ───────────────────────
#
# El preflight NO puede tener su propia copia de la política de filtrado: si la
# tuviera, describiría una preparación que no es la que se ejecuta, que es
# exactamente el defecto que documenta docs/53 §6.2. Estos alias existen para
# que `preflight.py` use LA MISMA función y LAS MISMAS listas, sin tocar nada
# privado y sin duplicar una sola regla.
#
# Van al final del módulo a propósito: son referencias a objetos ya definidos.

filter_pdb_content = _filter_pdb_content
resolve_executable = _resolve_executable
distancia_a_caja = _distancia_a_caja
WATER_RESIDUES = _WATER_RESIDUES
METAL_COFACTORS = _METAL_COFACTORS
STANDARD_RESIDUES = _STANDARD_RESIDUES

#: Cofactores orgánicos que sobreviven al filtro sin necesidad de whitelist.
#: Es `STANDARD_RESIDUES` menos los aminoácidos, sus variantes de protonación y
#: los residuos modificados — es decir, la lista positiva REAL del producto.
#: `docs/53 §6.2` la audita: no incluye UDP ni GSH. Se DERIVA de la constante
#: viva en vez de copiarse, para que no pueda quedar desincronizada.
_AMINO_ACIDS_AND_VARIANTS = {
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL",
    "HID", "HIE", "HIP", "CYX", "ASH", "GLH",
    "MSE", "SEP", "TPO", "PTR",
}
ORGANIC_COFACTORS_KEPT = frozenset(_STANDARD_RESIDUES - _AMINO_ACIDS_AND_VARIANTS)
