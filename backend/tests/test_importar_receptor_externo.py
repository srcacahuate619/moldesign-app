"""Pruebas de endurecimiento R6 y del endpoint POST /targets/importar-externo (Tanda 5).

Comprueba:
- R6: rechazo de redirecciones HTTP 302 y tope de 31 MiB en streaming (AlphaFold DB y RCSB PDB).
- MOLDESIGN_OFFLINE=1 y consentimiento por cuenta en red.py bloquean antes de abrir red.
- Importación externa RCSB holo crea receptor privado en «Tus receptores» con procedencia SHA-256.
- Estructuras apo o AlphaFold sin coordenadas explícitas devuelven 409 SITIO_NO_DETECTADO sin inventar caja.
- Contrato estricto (extra="forbid") rechaza cofactors_whitelist y fuente_declarada desde el cliente.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
import pytest_asyncio

from services.alphafold import client as af_client
from services.red import SalidaNoAutorizada
from tests.receptores_propios_ayudas import aislar_almacen
from tests.test_target_authorization import _Environment
from utils import file_handlers


@pytest_asyncio.fixture
async def entorno(tmp_path, monkeypatch):
    aislar_almacen(monkeypatch, tmp_path / "almacen")
    monkeypatch.setenv("MOLDESIGN_PDB_CACHE", str(tmp_path / "pdb_cache_empty"))
    env = _Environment(tmp_path / "targets.db")
    await env.start()
    try:
        yield env
    finally:
        await env.close()


def _pdb_holo() -> str:
    """Mínimo PDB válido con cadena A (proteína) y ligando co-cristalizado AQ4."""
    lines = ["HEADER    TRANSFERASE                             01-JAN-26   1M17"]
    atom_serial = 1
    for res_num in range(1, 25):
        x = 10.0 + (res_num % 5) * 1.5
        y = 10.0 + (res_num // 5) * 1.5
        z = 10.0
        for atom, dx, dy, dz, elem in (
            ("N", 0.0, 0.0, 0.0, "N"),
            ("CA", 1.2, 0.0, 0.0, "C"),
            ("C", 2.0, 0.8, 0.0, "C"),
            ("O", 2.0, 1.9, 0.0, "O"),
            ("CB", 1.2, -1.1, 0.6, "C"),
        ):
            lines.append(
                f"ATOM  {atom_serial:5d}  {atom:<3s} ALA A{res_num:4d}    "
                f"{x + dx:8.3f}{y + dy:8.3f}{z + dz:8.3f}  1.00 20.00          {elem:>2s}"
            )
            atom_serial += 1
    # Ligando orgánico AQ4 (>10 átomos pesados para que discover_pocket_from_pdb lo detecte).
    for i in range(12):
        lines.append(
            f"HETATM{atom_serial:5d}  C{i+1:<2d} AQ4 A 901    "
            f"{12.0 + i * 0.4:8.3f}{12.0:8.3f}{14.0:8.3f}  1.00 18.00           C"
        )
        atom_serial += 1
    lines.append("END")
    return "\n".join(lines) + "\n"


def _pdb_apo() -> str:
    return "\n".join(
        line for line in _pdb_holo().splitlines() if not line.startswith("HETATM")
    ) + "\n"


# ── R6: redirecciones 302 y tope de 31 MiB ───────────────────────────────────


def test_r6_alphafold_rechaza_redireccion_302(tmp_path, monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://127.0.0.1:9999/evil"})

    real_client = httpx.Client
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        af_client.httpx,
        "Client",
        lambda **kw: real_client(transport=transport, **{k: v for k, v in kw.items() if k != "transport"}),
    )
    with patch("services.red.exigir_permiso"):
        with pytest.raises(ValueError, match="Redirección HTTP rechazada"):
            af_client._download_file("https://alphafold.ebi.ac.uk/files/AF-P08908-F1-model_v4.pdb", str(tmp_path / "x.pdb"), "u1")
    assert not (tmp_path / "x.pdb").exists()


def test_r6_alphafold_aborta_archivo_mayor_a_31_mib(tmp_path, monkeypatch):
    monkeypatch.setattr(af_client, "MAX_STRUCTURE_DOWNLOAD_BYTES", 1024)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"A" * 2048)

    real_client = httpx.Client
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        af_client.httpx,
        "Client",
        lambda **kw: real_client(transport=transport, **{k: v for k, v in kw.items() if k != "transport"}),
    )
    with patch("services.red.exigir_permiso"):
        with pytest.raises(ValueError, match="tope de 31 MiB"):
            af_client._download_file("https://alphafold.ebi.ac.uk/files/AF-P08908-F1-model_v4.pdb", str(tmp_path / "big.pdb"), "u1")
    assert not (tmp_path / "big.pdb").exists()


@pytest.mark.asyncio
async def test_r6_rcsb_rechaza_302_y_tope_streaming(tmp_path, monkeypatch):
    monkeypatch.setenv("MOLDESIGN_PDB_CACHE", str(tmp_path / "no_cache"))
    real_async_client = httpx.AsyncClient

    def redirect_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://169.254.169.254/latest"})

    monkeypatch.setattr(
        file_handlers.httpx,
        "AsyncClient",
        lambda **kw: real_async_client(transport=httpx.MockTransport(redirect_handler), **kw),
    )
    with patch("services.red.exigir_permiso"):
        with pytest.raises(ValueError, match="Redirección HTTP rechazada"):
            await file_handlers.download_pdb_from_rcsb("1M17", user_id="u1")

    monkeypatch.setattr(file_handlers, "MAX_RCSB_DOWNLOAD_BYTES", 512)

    def huge_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"ATOM " + b"X" * 1024)

    monkeypatch.setattr(
        file_handlers.httpx,
        "AsyncClient",
        lambda **kw: real_async_client(transport=httpx.MockTransport(huge_handler), **kw),
    )
    with patch("services.red.exigir_permiso"):
        with pytest.raises(ValueError, match="tope de 31 MiB"):
            await file_handlers.download_pdb_from_rcsb("1M17", user_id="u1")


# ── POST /targets/importar-externo ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_importar_externo_rechaza_campos_prohibidos(entorno):
    usuario = await entorno.user("ana")
    cliente = entorno.client(usuario)

    r1 = cliente.post("/targets/importar-externo", json={
        "fuente": "rcsb", "identificador": "1M17", "cofactors_whitelist": ["ZN"],
    })
    assert r1.status_code == 422

    r2 = cliente.post("/targets/importar-externo", json={
        "fuente": "rcsb", "identificador": "1M17", "fuente_declarada": "boltz2",
    })
    assert r2.status_code == 422


@pytest.mark.asyncio
async def test_importar_externo_bloqueado_en_modo_offline(entorno, monkeypatch):
    monkeypatch.setenv("MOLDESIGN_OFFLINE", "1")
    usuario = await entorno.user("ana")
    resp = entorno.client(usuario).post("/targets/importar-externo", json={
        "fuente": "rcsb", "identificador": "1M17",
    })
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_importar_externo_alphafold_sin_coordenadas_devuelve_409_sitio_no_detectado(entorno, monkeypatch):
    usuario = await entorno.user("ana")
    fake_entry = af_client.AlphaFoldEntry(
        uniprot_id="P08908", gene="HTR1A", organism="Homo sapiens",
        model_url="https://alphafold.ebi.ac.uk/files/AF-P08908-F1-model_v4.pdb",
        pae_url=None, plddt_url=None, confidence_version=4, model_created_date="2024-01-01", sequence_length=422,
    )

    async def fake_lookup(uid: str, user_id: str | None = None):
        assert user_id == str(usuario.id)
        return fake_entry

    monkeypatch.setattr(af_client, "lookup_uniprot", fake_lookup)
    resp = entorno.client(usuario).post("/targets/importar-externo", json={
        "fuente": "alphafold", "identificador": "P08908",
    })
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "SITIO_NO_DETECTADO"


@pytest.mark.asyncio
async def test_importar_externo_rcsb_holo_y_apo(entorno, monkeypatch):
    from services.targets import perfil_receptor
    from services.targets import ingestion_manager

    usuario = await entorno.user("ana")
    holo_pdb = _pdb_holo()
    apo_pdb = _pdb_apo()

    async def fake_download(pdb_id: str, user_id: str | None = None) -> str:
        assert user_id == str(usuario.id)
        return holo_pdb if pdb_id == "1M17" else apo_pdb

    monkeypatch.setattr(file_handlers, "download_pdb_from_rcsb", fake_download)

    async def fake_prepare(pdb_id: str, **kwargs):
        from utils.local_storage import write_text
        from utils.file_handlers import StoragePath
        prepared = StoragePath.target_prepared(pdb_id)
        await write_text(prepared, "ATOM      1  N   ALA A   1      10.000  10.000  10.000  1.00  0.00     0.000 N\n")
        return prepared

    monkeypatch.setattr(ingestion_manager, "prepare_target", fake_prepare)

    # 1. Estructura holo -> crea receptor privado en Tus receptores con procedencia SHA-256.
    resp = entorno.client(usuario).post("/targets/importar-externo", json={
        "fuente": "rcsb", "identificador": "1M17", "nombre": "EGFR externo",
    })
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["pdb_id"].startswith("USR_")
    assert body["is_private"] is True
    assert body["name"] == "EGFR externo"
    perfil = perfil_receptor.cargar(body["pdb_id"])
    assert perfil is not None
    assert perfil["origen_externo"]["fuente"] == "rcsb"
    assert perfil["origen_externo"]["identificador"] == "1M17"
    assert perfil["origen_externo"]["url"] == "https://files.rcsb.org/download/1M17.pdb"
    assert perfil["origen_externo"]["sha256"] == hashlib.sha256(holo_pdb.encode("utf-8")).hexdigest()

    # 2. Estructura apo sin grid_center -> 409 SITIO_NO_DETECTADO (nunca inventa caja).
    resp_apo = entorno.client(usuario).post("/targets/importar-externo", json={
        "fuente": "rcsb", "identificador": "6VXX",
    })
    assert resp_apo.status_code == 409, resp_apo.text
    assert resp_apo.json()["detail"]["code"] == "SITIO_NO_DETECTADO"


@pytest.mark.asyncio
async def test_alphafold_lookup_y_search_devuelven_422_y_403_en_lugar_de_500_o_200(entorno, monkeypatch):
    from services.red import SalidaNoAutorizada

    usuario = await entorno.user("ana")
    client = entorno.client(usuario)

    # UniProt ID inválido en lookup -> 422 (antes lanzaba ValueError sin capturar -> 500).
    res_bad = client.get("/targets/alphafold/lookup/no-valido!")
    assert res_bad.status_code == 422

    # Redirección 3xx en descarga durante lookup -> 422 (antes except Exception devolvía 200 OK).
    fake_entry = af_client.AlphaFoldEntry(
        uniprot_id="P08908", gene="HTR1A", organism="Homo sapiens",
        model_url="https://alphafold.ebi.ac.uk/files/AF-P08908-F1-model_v4.pdb",
        pae_url=None, plddt_url=None, confidence_version=4, model_created_date="2024-01-01", sequence_length=422,
    )

    async def fake_lookup(uid: str, user_id: str | None = None):
        return fake_entry

    async def fake_redirect(entry, output_dir=None, user_id=None):
        raise ValueError("Redirección HTTP rechazada por política de red.")

    monkeypatch.setattr(af_client, "lookup_uniprot", fake_lookup)
    monkeypatch.setattr(af_client, "download_structure", fake_redirect)
    res_redir = client.get("/targets/alphafold/lookup/P08908")
    assert res_redir.status_code == 422

    # SalidaNoAutorizada en search -> 403 (antes 500).
    async def fake_search_denied(gene: str, organism: str = "Homo sapiens", user_id: str | None = None):
        raise SalidaNoAutorizada("Salida bloqueada")

    monkeypatch.setattr(af_client, "search_by_gene", fake_search_denied)
    res_search = client.get("/targets/alphafold/search?gene=EGFR")
    assert res_search.status_code == 403


def test_contexto_estructural_no_clasifica_sodio_pdb_como_polar():
    from services.dossier.contexto_estructural import _Atomo

    sodio = _Atomo("HETATM", "A", "501", "", "NA", "NA", "", 1.0, (0.0, 0.0, 0.0), "NA")
    niquel = _Atomo("HETATM", "A", "502", "", "NI", "NI", "", 1.0, (1.0, 0.0, 0.0), "NI")
    nitrogeno_pdbqt = _Atomo("HETATM", "A", "901", "", "LIG", "N1", "", 1.0, (2.0, 0.0, 0.0), "NA")
    assert sodio.polar is False
    assert niquel.polar is False
    assert nitrogeno_pdbqt.polar is True
