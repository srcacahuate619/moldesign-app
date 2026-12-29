"""
services/alphafold/client.py

Cliente para la API REST de AlphaFold Database (EBI).

Fuentes de datos:
- AlphaFold DB: https://alphafold.ebi.ac.uk/
- API docs: https://alphafold.ebi.ac.uk/api-docs
- Referencia: Jumper et al., Nature 596:583-589 (2021)
- Cobertura: ~214M proteínas (AlphaFold DB v4)

Principio científico:
  Las estructuras de AlphaFold son modelos computacionales validados
  contra CASP14, con precisión comparable a datos experimentales para
  regiones de alta confianza (pLDDT > 90). Sin embargo, para docking,
  se recomienda usar solo regiones con pLDDT > 70 y reportar
  explícitamente que el target es una estructura predicha.
"""

from __future__ import annotations

import asyncio
import json
import re
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from utils.logger import get_logger

log = get_logger(__name__)

ALPHAFOLD_API_BASE = "https://alphafold.ebi.ac.uk/api"
ALPHAFOLD_FILES_BASE = "https://alphafold.ebi.ac.uk/files"
MAX_STRUCTURE_DOWNLOAD_BYTES = 31 * 1024 * 1024  # 31 MiB streaming cap (R6)
_UNIPROT_RE = re.compile(r"^[A-Z0-9]{6,10}$")


@dataclass
class AlphaFoldEntry:
    """Metadata de una entrada de AlphaFold DB."""
    uniprot_id: str
    gene: str | None
    organism: str | None
    model_url: str
    pae_url: str | None
    plddt_url: str | None
    confidence_version: int
    model_created_date: str | None
    sequence_length: int | None

    # Cuántos residuos tienen pLDDT > 70 (calculado tras descargar)
    high_confidence_residues: int | None = None
    total_residues: int | None = None
    mean_plddt: float | None = None


@dataclass
class AlphaFoldStructure:
    """Estructura descargada de AlphaFold, lista para preparación."""
    entry: AlphaFoldEntry
    pdb_path: str  # Ruta al archivo PDB/CIF descargado
    plddt_scores: list[float] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _api_get(endpoint: str, user_id: str | None = None) -> Any:
    """GET síncrono a la API de AlphaFold DB sin redirecciones y con tope de bytes (R6)."""
    url = f"{ALPHAFOLD_API_BASE}{endpoint}"
    from services.red import exigir_permiso
    exigir_permiso(url, user_id)
    try:
        with httpx.Client(timeout=30.0, follow_redirects=False) as client:
            with client.stream("GET", url, headers={"Accept": "application/json"}) as response:
                if response.is_redirect or 300 <= response.status_code < 400:
                    raise ValueError("Redirección HTTP rechazada por política de red.")
                if response.status_code == 404:
                    return None
                response.raise_for_status()
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes(8192):
                    total += len(chunk)
                    if total > MAX_STRUCTURE_DOWNLOAD_BYTES:
                        raise ValueError("La respuesta de AlphaFold DB excede el tope de 31 MiB.")
                    chunks.append(chunk)
                return json.loads(b"".join(chunks).decode("utf-8"))
    except httpx.HTTPError as e:
        log.error("error conectando a AlphaFold DB API", error=str(e))
        raise


def _download_file(url: str, dest: str, user_id: str | None = None) -> None:
    """Descarga un archivo de AlphaFold DB sin seguir redirecciones 302 y con tope de 31 MiB (R6)."""
    from services.red import exigir_permiso
    exigir_permiso(url, user_id)
    dest_path = Path(dest)
    try:
        with httpx.Client(timeout=120.0, follow_redirects=False) as client:
            with client.stream("GET", url) as response:
                if response.is_redirect or 300 <= response.status_code < 400:
                    raise ValueError("Redirección HTTP rechazada por política de red.")
                response.raise_for_status()
                content_length = response.headers.get("content-length")
                if content_length and content_length.isdigit() and int(content_length) > MAX_STRUCTURE_DOWNLOAD_BYTES:
                    raise ValueError("El archivo de AlphaFold DB excede el tope de 31 MiB.")
                total = 0
                with open(dest_path, "wb") as f:
                    for chunk in response.iter_bytes(8192):
                        if not chunk:
                            continue
                        total += len(chunk)
                        if total > MAX_STRUCTURE_DOWNLOAD_BYTES:
                            raise ValueError("El archivo de AlphaFold DB excede el tope de 31 MiB.")
                        f.write(chunk)
    except Exception:
        dest_path.unlink(missing_ok=True)
        raise


def _parse_plddt_from_pdb(pdb_path: str) -> list[float]:
    """
    Extrae pLDDT scores del B-factor column del PDB de AlphaFold.
    AlphaFold almacena pLDDT como B-factor en las líneas ATOM.
    Solo toma Cα para evitar duplicados por residuo.
    """
    scores = []
    with open(pdb_path) as f:
        for line in f:
            if line.startswith("ATOM") and line[12:16].strip() == "CA":
                try:
                    bfactor = float(line[60:66].strip())
                    scores.append(bfactor)
                except (ValueError, IndexError):
                    continue
    return scores


async def lookup_uniprot(uniprot_id: str, user_id: str | None = None) -> AlphaFoldEntry | None:
    """
    Busca una proteína en AlphaFold DB por UniProt accession.

    Args:
        uniprot_id: UniProt accession (ej: P08908 para 5-HT1A humano)
        user_id: Identificador de la cuenta autenticada para consentimiento de red.

    Returns:
        AlphaFoldEntry con metadata del modelo, o None si no existe.
    """
    cleaned = uniprot_id.strip().upper()
    if not _UNIPROT_RE.fullmatch(cleaned):
        raise ValueError(f"UniProt ID inválido: {uniprot_id!r}")
    data = await asyncio.to_thread(_api_get, f"/prediction/{cleaned}", user_id)

    if data is None or (isinstance(data, list) and len(data) == 0):
        log.info("proteína no encontrada en AlphaFold DB", uniprot_id=uniprot_id)
        return None

    # La API devuelve una lista; tomamos el primer resultado
    entry_data = data[0] if isinstance(data, list) else data
    raw_acc = str(entry_data.get("uniprotAccession") or cleaned).strip().upper()
    safe_acc = raw_acc if _UNIPROT_RE.fullmatch(raw_acc) else cleaned

    return AlphaFoldEntry(
        uniprot_id=safe_acc,
        gene=entry_data.get("gene"),
        organism=entry_data.get("organismScientificName"),
        model_url=entry_data.get("pdbUrl", ""),
        pae_url=entry_data.get("paeImageUrl"),
        plddt_url=entry_data.get("cifUrl"),
        confidence_version=entry_data.get("confidenceVersion", 0),
        model_created_date=entry_data.get("modelCreatedDate"),
        sequence_length=entry_data.get("uniprotEnd"),
    )


async def download_structure(
    entry: AlphaFoldEntry,
    output_dir: str | None = None,
    user_id: str | None = None,
) -> AlphaFoldStructure:
    """
    Descarga la estructura PDB de AlphaFold DB y analiza la confianza.

    Args:
        entry: Metadata de AlphaFold DB obtenida con lookup_uniprot
        output_dir: Directorio de destino (usa temp si no se especifica)

    Returns:
        AlphaFoldStructure con la ruta al archivo y análisis de confianza.

    Limitaciones transparentes:
    - La estructura es un MODELO computacional, no datos experimentales
    - Regiones con pLDDT < 50 son esencialmente no modeladas
    - Regiones con pLDDT 50-70 deben tratarse con precaución
    - Solo regiones con pLDDT > 70 son razonablemente confiables para docking
    """
    if not entry.model_url:
        raise ValueError(f"No hay URL de modelo para {entry.uniprot_id}")
    safe_uid = str(entry.uniprot_id or "").strip().upper()
    if not _UNIPROT_RE.fullmatch(safe_uid):
        raise ValueError(f"UniProt ID inválido: {entry.uniprot_id!r}")

    if output_dir is None:
        output_dir = tempfile.mkdtemp(prefix="alphafold_")

    pdb_filename = f"AF-{safe_uid}-F1-model_v4.pdb"
    pdb_path = str((Path(output_dir) / pdb_filename).resolve())
    if not Path(pdb_path).is_relative_to(Path(output_dir).resolve()):
        raise ValueError("Ruta de destino fuera del directorio permitido.")

    await asyncio.to_thread(_download_file, entry.model_url, pdb_path, user_id)

    # Analizar confianza
    plddt_scores = await asyncio.to_thread(_parse_plddt_from_pdb, pdb_path)

    warnings = []
    high_conf = sum(1 for s in plddt_scores if s > 70)
    total = len(plddt_scores)
    mean_plddt = sum(plddt_scores) / total if total > 0 else 0.0

    entry.high_confidence_residues = high_conf
    entry.total_residues = total
    entry.mean_plddt = round(mean_plddt, 2)

    # Generar warnings científicos
    if mean_plddt < 50:
        warnings.append(
            f"CRÍTICO: pLDDT medio = {mean_plddt:.1f}. "
            "La estructura predicha tiene confianza muy baja. "
            "Los resultados de docking serán ALTAMENTE POCO CONFIABLES."
        )
    elif mean_plddt < 70:
        warnings.append(
            f"ADVERTENCIA: pLDDT medio = {mean_plddt:.1f}. "
            "Regiones significativas de la estructura tienen baja confianza. "
            "Los resultados de docking deben interpretarse con precaución."
        )

    if total > 0 and high_conf / total < 0.5:
        warnings.append(
            f"Solo {high_conf}/{total} residuos ({100*high_conf/total:.0f}%) "
            "tienen pLDDT > 70. Considerar usar solo la región de alta confianza."
        )

    warnings.append(
        "Este target usa una estructura PREDICHA por AlphaFold2 "
        f"(UniProt: {entry.uniprot_id}), no datos experimentales. "
        "Los resultados tienen mayor incertidumbre que con estructuras cryo-EM/cristalográficas."
    )

    log.info(
        "estructura AlphaFold descargada",
        uniprot_id=entry.uniprot_id,
        total_residues=total,
        high_confidence_residues=high_conf,
        mean_plddt=mean_plddt,
        warnings_count=len(warnings),
    )

    return AlphaFoldStructure(
        entry=entry,
        pdb_path=pdb_path,
        plddt_scores=plddt_scores,
        warnings=warnings,
    )


async def search_by_gene(
    gene_name: str,
    organism: str = "Homo sapiens",
    user_id: str | None = None,
) -> list[AlphaFoldEntry]:
    """
    Busca proteínas en AlphaFold DB por nombre de gen.

    Nota: La API de AlphaFold DB no tiene búsqueda directa por gen.
    Este método usa UniProt API como intermediario.

    Args:
        gene_name: Nombre del gen (ej: HTR1A, DRD2)
        organism: Nombre científico del organismo
        user_id: Identificador de la cuenta autenticada para consentimiento de red.

    Returns:
        Lista de entradas de AlphaFold DB encontradas.
    """
    # Buscar en UniProt primero (URL-encoded + streaming con tope de 31 MiB, sin 3xx)
    from urllib.parse import urlencode
    clean_gene = re.sub(r"[^A-Za-z0-9_.-]", "", gene_name.strip())[:50]
    clean_org = re.sub(r"[\r\n&?#]+", " ", organism.strip())[:80]
    if not clean_gene:
        raise ValueError("Nombre de gen inválido.")
    qs = urlencode({
        "query": f"gene:{clean_gene} AND organism_name:{clean_org}",
        "format": "json",
        "size": "5",
        "fields": "accession,gene_names,organism_name",
    })
    uniprot_url = f"https://rest.uniprot.org/uniprotkb/search?{qs}"

    def _search_uniprot():
        from services.red import exigir_permiso
        exigir_permiso(uniprot_url, user_id)
        try:
            with httpx.Client(timeout=30.0, follow_redirects=False) as client:
                with client.stream("GET", uniprot_url, headers={"Accept": "application/json"}) as response:
                    if response.is_redirect or 300 <= response.status_code < 400:
                        raise ValueError("Redirección HTTP rechazada por política de red.")
                    response.raise_for_status()
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes(8192):
                        total += len(chunk)
                        if total > MAX_STRUCTURE_DOWNLOAD_BYTES:
                            raise ValueError("La respuesta de UniProt excede el tope de 31 MiB.")
                        chunks.append(chunk)
                    return json.loads(b"".join(chunks).decode("utf-8"))
        except httpx.HTTPError as e:
            log.warning("error buscando en UniProt", error=str(e))
            return None

    data = await asyncio.to_thread(_search_uniprot)
    if not data or "results" not in data:
        return []

    entries = []
    for result in data["results"][:5]:
        uniprot_id = result.get("primaryAccession")
        if uniprot_id:
            entry = await lookup_uniprot(uniprot_id, user_id=user_id)
            if entry:
                entries.append(entry)

    return entries
