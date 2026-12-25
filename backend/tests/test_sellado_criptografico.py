"""Suite de verificación del sellado criptográfico externo opt-in (Eje 5C).

Cubre:
1. RFC 3161 (.tsr) con PKI real y OpenSSL (`openssl ts -reply` y `openssl ts -verify`):
   - verificación 100 % offline (firma CMS, messageImprint, nonce, política, vigencia en
     genTime, EKU `id-kp-timeStamping`, cadena X.509 hasta raíz de confianza);
   - controles negativos: digest alterado, falta de raíces (`TSA_NO_VERIFICABLE_SIN_CADENA`),
     CA equivocada, falta de EKU timestamping, nonce incorrecto, política incorrecta, firma corrupta.
2. OpenTimestamps (.ots v1):
   - emisión de recibo pendiente (`OTS_PENDIENTE`, `verified_offline_bitcoin=False`);
   - actualización diferida (`actualizar_sello_ots`) → `OTS_COMPLETO_REQUIERE_VERIFICACION_EXTERNA`
     con `verified_offline_bitcoin=False` (nunca promete verificación offline de Bitcoin);
   - controles negativos: cabecera inválida, digest erróneo, truncamiento, basura al final, op inválida.
3. Envolvente no circular (`*_sellado.zip`) + verificador offline + CLI `scripts/verify_sello.py`:
   - `dossier.zip` v1 real permanece bit-a-bit intacto (`ZIP_STORED`) y pasa `verificar_paquete`;
   - alteración de 1 byte en `dossier.zip` o en `.tsr` falla verificación y CLI con código 1;
   - protección anti zip-slip en el envolvente exterior.
4. Puerta de red `services/red.py` y veto `MOLDESIGN_OFFLINE=1` (0 fugas).
5. SQLite v32 (`evidence_seals` indexada por `artifact_sha256`), migración v31→v32,
   endpoints `/sellado/*` y cierre de fila muerta `Hash del Registro: N/A` en PDF Solana.
"""

from __future__ import annotations

import hashlib
import io
import json
import shutil
import sqlite3
import subprocess
import sys
import uuid
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import core.database as db_mod
from core.models import Base, EvidenceSealORM
from services import red
from services.sellado.contrato import (
    ESTADO_OTS_COMPLETO_EXTERNO,
    ESTADO_OTS_INVALIDA,
    ESTADO_OTS_PENDIENTE,
    ESTADO_TSA_INVALIDA,
    ESTADO_TSA_SIN_CADENA,
    ESTADO_TSA_VALIDA,
)
from services.sellado.digest import sha256_bytes
from services.sellado.envelope import construir_envolvente_sellado
from services.sellado.ots import (
    ATTESTATION_BITCOIN,
    ATTESTATION_PENDING,
    OP_APPEND,
    OP_SHA256,
    TAG_ATTESTATION,
    _encode_varbytes,
    _encode_varuint,
    actualizar_sello_ots,
    construir_ots_desde_respuestas,
    inspeccionar_ots,
    solicitar_sello_ots,
)
from services.sellado.rfc3161 import (
    construir_timestamp_req,
    extraer_cadena_pem_de_tsr,
    solicitar_sello_tsa,
    verificar_tsr_offline,
)
from services.sellado.storage import (
    actualizar_sello_ots_en_db,
    buscar_sellos_por_hash,
    intentar_actualizar_ots_pendientes,
    registrar_sello,
)
from services.sellado.verify import verificar_envolvente_bytes

REPO_ROOT = Path(__file__).resolve().parents[2]
VERIFY_SELLO_CLI = REPO_ROOT / "scripts" / "verify_sello.py"
HAS_OPENSSL = shutil.which("openssl") is not None


# ── Helpers PKI / OpenSSL para pruebas RFC 3161 reales ───────────────────────


def _generar_pki_tsa(tmp_path: Path, *, con_eku_timestamping: bool = True) -> dict[str, Path | bytes]:
    ahora = datetime.now(UTC)

    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "MolDesign Test TSA Root CA")])
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(ahora - timedelta(days=1))
        .not_valid_after(ahora + timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=1), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    tsa_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    tsa_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "MolDesign Test TSA Signer")])
    builder = (
        x509.CertificateBuilder()
        .subject_name(tsa_name)
        .issuer_name(ca_name)
        .public_key(tsa_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(ahora - timedelta(days=1))
        .not_valid_after(ahora + timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()),
            critical=False,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(tsa_key.public_key()), critical=False)
    )
    if con_eku_timestamping:
        builder = builder.add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.TIME_STAMPING]),
            critical=True,
        )
    else:
        builder = builder.add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]),
            critical=False,
        )
    tsa_cert = builder.sign(ca_key, hashes.SHA256())

    # Otra CA distinta para control negativo
    other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    other_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Untrusted Other Root CA")])
    other_cert = (
        x509.CertificateBuilder()
        .subject_name(other_name)
        .issuer_name(other_name)
        .public_key(other_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(ahora - timedelta(days=1))
        .not_valid_after(ahora + timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .sign(other_key, hashes.SHA256())
    )

    ca_pem = ca_cert.public_bytes(serialization.Encoding.PEM)
    tsa_pem = tsa_cert.public_bytes(serialization.Encoding.PEM)
    tsa_key_pem = tsa_key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    other_pem = other_cert.public_bytes(serialization.Encoding.PEM)

    ca_path = tmp_path / "ca.pem"
    tsa_path = tmp_path / "tsa.pem"
    tsa_key_path = tmp_path / "tsa.key"
    other_path = tmp_path / "other_ca.pem"
    serial_path = tmp_path / "tsa.serial"
    conf_path = tmp_path / "tsa.cnf"

    ca_path.write_bytes(ca_pem)
    tsa_path.write_bytes(tsa_pem)
    tsa_key_path.write_bytes(tsa_key_pem)
    other_path.write_bytes(other_pem)
    serial_path.write_text("01\n", encoding="utf-8")
    conf_path.write_text(
        f"""
[ tsa ]
default_tsa = tsa_config1

[ tsa_config1 ]
serial = {serial_path.as_posix()}
crypto_device = builtin
signer_cert = {tsa_path.as_posix()}
certs = {ca_path.as_posix()}
signer_key = {tsa_key_path.as_posix()}
signer_digest = sha256
default_policy = 1.2.3.4.1
other_policies = 1.2.3.4.5.6
digests = sha256, sha384, sha512
accuracy = secs:1
clock_precision_digits = 0
ordering = no
tsa_name = yes
ess_cert_id_chain = no
ess_cert_id_alg = sha256
""".strip()
        + "\n",
        encoding="utf-8",
    )
    return {
        "ca_path": ca_path,
        "tsa_path": tsa_path,
        "other_path": other_path,
        "conf_path": conf_path,
        "ca_pem": ca_pem,
        "tsa_pem": tsa_pem,
        "other_pem": other_pem,
    }


def _emitir_tsr_con_openssl(pki: dict[str, Path | bytes], req_der: bytes, tmp_path: Path) -> bytes:
    tsq = tmp_path / "req.tsq"
    tsr = tmp_path / "resp.tsr"
    tsq.write_bytes(req_der)
    proc = subprocess.run(
        [
            "openssl",
            "ts",
            "-reply",
            "-config",
            str(pki["conf_path"]),
            "-queryfile",
            str(tsq),
            "-out",
            str(tsr),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"openssl ts -reply falló: {proc.stderr}"
    return tsr.read_bytes()


def _construir_rama_ots_pendiente(calendar_url: str, salt: bytes = b"\x11\x22\x33\x44") -> bytes:
    uri_payload = _encode_varbytes(calendar_url.encode("utf-8"))
    return (
        bytes([OP_APPEND])
        + _encode_varbytes(salt)
        + bytes([OP_SHA256, TAG_ATTESTATION])
        + ATTESTATION_PENDING
        + _encode_varbytes(uri_payload)
    )


def _construir_sufijo_ots_bitcoin(block_height: int, extra_salt: bytes = b"\xaa\xbb") -> bytes:
    payload = _encode_varuint(block_height)
    return (
        bytes([OP_APPEND])
        + _encode_varbytes(extra_salt)
        + bytes([OP_SHA256, TAG_ATTESTATION])
        + ATTESTATION_BITCOIN
        + _encode_varbytes(payload)
    )


def _construir_dossier_zip_valido_minimo() -> bytes:
    """Construye un dossier.zip v1 válido que pasa ``services.dossier.verify.verificar_paquete``."""
    raiz = "caso-test-sellado"
    archivos = {
        "dossier.json": b'{"case_id":"case-01","task_id":"task-01"}\n',
        "README.txt": b"Paquete de prueba\n",
    }
    manifest_files = [
        {
            "path": path,
            "estado": "REGISTRADO",
            "tamano": len(contenido),
            "sha256": sha256_bytes(contenido),
        }
        for path, contenido in sorted(archivos.items())
    ]
    manifest_bytes = (
        json.dumps(
            {
                "manifest_version": 1,
                "case_id": "case-01",
                "task_id": "task-01",
                "molecule_id": "mol-01",
                "files": manifest_files,
            },
            indent=2,
        )
        + "\n"
    ).encode("utf-8")

    todos = dict(archivos)
    todos["manifest.json"] = manifest_bytes
    checksums_lines = sorted(f"{sha256_bytes(todos[p])}  {p}" for p in todos)
    checksums_bytes = ("\n".join(checksums_lines) + "\n").encode("utf-8")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for path, data in sorted(todos.items()):
            zf.writestr(f"{raiz}/{path}", data)
        zf.writestr(f"{raiz}/checksums.sha256", checksums_bytes)
    return buf.getvalue()


# ── 1. RFC 3161 real con OpenSSL y controles negativos ───────────────────────


@pytest.mark.skipif(not HAS_OPENSSL, reason="OpenSSL CLI no disponible en PATH")
def test_rfc3161_verificacion_offline_y_cruce_openssl_con_controles_negativos(tmp_path: Path):
    pki = _generar_pki_tsa(tmp_path, con_eku_timestamping=True)
    artefacto = b"Contenido cientifico determinista MolDesign 1.0.4\n"
    art_path = tmp_path / "dossier.zip"
    art_path.write_bytes(artefacto)
    digest_hex = sha256_bytes(artefacto)

    req_der, nonce = construir_timestamp_req(digest_hex, policy_oid="1.2.3.4.1", cert_req=True)
    tsr_bytes = _emitir_tsr_con_openssl(pki, req_der, tmp_path)
    tsr_path = tmp_path / "dossier.zip.tsr"
    tsr_path.write_bytes(tsr_bytes)

    # Verificación cruzada independiente con `openssl ts -verify`
    ov = subprocess.run(
        [
            "openssl",
            "ts",
            "-verify",
            "-in",
            str(tsr_path),
            "-data",
            str(art_path),
            "-CAfile",
            str(pki["ca_path"]),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ov.returncode == 0, f"openssl ts -verify falló: {ov.stdout} {ov.stderr}"

    # 1a. Verificación offline positiva con nuestra cadena de confianza
    chain_pem = extraer_cadena_pem_de_tsr(tsr_bytes)
    assert chain_pem is not None
    ok = verificar_tsr_offline(
        tsr_bytes,
        digest_hex,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
        extra_certs_pem=chain_pem,
        expected_nonce=nonce,
        expected_policy_oid="1.2.3.4.1",
    )
    assert ok["status"] == ESTADO_TSA_VALIDA
    assert ok["valid"] is True
    assert ok["signature_cryptographically_valid"] is True
    assert "No prueba autoría ni validez científica" in ok["what_it_proves"]

    # 1b. Control negativo: sin raíces de confianza -> TSA_NO_VERIFICABLE_SIN_CADENA (nunca válido)
    sin_raices = verificar_tsr_offline(tsr_bytes, digest_hex, trust_roots_pem=None)
    assert sin_raices["status"] == ESTADO_TSA_SIN_CADENA
    assert sin_raices["valid"] is False

    # 1c. Control negativo: CA distinta -> TSA_INVALIDA
    ca_mala = verificar_tsr_offline(
        tsr_bytes,
        digest_hex,
        trust_roots_pem=pki["other_pem"],  # type: ignore[arg-type]
    )
    assert ca_mala["status"] == ESTADO_TSA_INVALIDA
    assert ca_mala["valid"] is False

    # 1d. Control negativo: digest del artefacto alterado -> TSA_INVALIDA
    otro_digest = sha256_bytes(artefacto + b"x")
    alterado = verificar_tsr_offline(
        tsr_bytes,
        otro_digest,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
    )
    assert alterado["status"] == ESTADO_TSA_INVALIDA
    assert alterado["valid"] is False

    # 1e. Control negativo: nonce incorrecto -> TSA_INVALIDA
    mal_nonce = verificar_tsr_offline(
        tsr_bytes,
        digest_hex,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
        expected_nonce=nonce + 1,
    )
    assert mal_nonce["status"] == ESTADO_TSA_INVALIDA

    # 1f. Control negativo: política incorrecta -> TSA_INVALIDA
    mala_pol = verificar_tsr_offline(
        tsr_bytes,
        digest_hex,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
        expected_policy_oid="1.2.3.4.999",
    )
    assert mala_pol["status"] == ESTADO_TSA_INVALIDA

    # 1g. Control negativo: firma CMS corrompida (últimos bytes) -> TSA_INVALIDA
    mutado = bytearray(tsr_bytes)
    mutado[-5] ^= 0xFF
    corrupto = verificar_tsr_offline(
        bytes(mutado),
        digest_hex,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
    )
    assert corrupto["status"] == ESTADO_TSA_INVALIDA
    assert corrupto["valid"] is False


def test_rfc3161_rechaza_certificado_sin_eku_timestamping(tmp_path: Path):
    """Un certificado normal (sin EKU id-kp-timeStamping) jamás pasa como TSA válida."""
    from services.sellado.rfc3161 import _verificar_cadena_hasta_raiz

    pki = _generar_pki_tsa(tmp_path, con_eku_timestamping=False)
    hoja = x509.load_pem_x509_certificate(pki["tsa_pem"])  # type: ignore[arg-type]
    raiz = x509.load_pem_x509_certificate(pki["ca_pem"])  # type: ignore[arg-type]
    ok, motivo, root_fp = _verificar_cadena_hasta_raiz(hoja, [], [raiz], datetime.now(UTC))
    assert ok is False
    assert root_fp is None
    assert "timeStamping" in motivo


# ── 2. OpenTimestamps (.ots v1): honestidad, upgrade y controles negativos ───


def test_ots_emision_inspeccion_upgrade_y_controles_negativos(tmp_path: Path, monkeypatch):
    from services import provider_config_store as store

    secreto = tmp_path / "secret_key"
    secreto.write_text("a" * 64, encoding="utf-8")
    monkeypatch.setattr(store, "_STORE_DIR", tmp_path)
    monkeypatch.setattr(store, "_STORE_FILE", tmp_path / "provider_config.json")
    monkeypatch.setattr(store, "_SECRET_KEY_FILE", secreto)
    monkeypatch.delenv("MOLDESIGN_OFFLINE", raising=False)

    user_id = str(uuid.uuid4())
    red.otorgar("ots-a-pool", user_id=user_id)

    digest_hex = sha256_bytes(b"dossier-ots-test")
    rama_pend = _construir_rama_ots_pendiente("https://a.pool.opentimestamps.org")
    ots_pend = construir_ots_desde_respuestas(digest_hex, [rama_pend])

    info_pend = inspeccionar_ots(ots_pend, digest_hex)
    assert info_pend["status"] == ESTADO_OTS_PENDIENTE
    assert info_pend["valid_structure"] is True
    assert info_pend["verified_offline_bitcoin"] is False
    assert len(info_pend["pending_commitments"]) == 1
    assert "NO prueba fecha en Bitcoin" in info_pend["what_it_proves"]

    # Upgrade diferido simulando respuesta del calendario con atestación de bloque Bitcoin
    sufijo_btc = _construir_sufijo_ots_bitcoin(block_height=875_432)

    class _FakeResp:
        status_code = 200
        content = sufijo_btc

    class _FakeClient:
        def __init__(self, *a, **kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, headers=None):
            assert "/timestamp/" in url
            return _FakeResp()

    import httpx

    monkeypatch.setattr(httpx, "Client", _FakeClient)
    up = actualizar_sello_ots(ots_pend, digest_hex, user_id=user_id)
    assert up["upgraded"] is True
    assert up["status"] == ESTADO_OTS_COMPLETO_EXTERNO
    assert up["bitcoin_block_heights"] == [875_432]

    info_comp = inspeccionar_ots(up["ots_bytes"], digest_hex)
    assert info_comp["status"] == ESTADO_OTS_COMPLETO_EXTERNO
    # Honestidad explícita: nunca afirma verificación offline de Bitcoin
    assert info_comp["verified_offline_bitcoin"] is False
    assert info_comp["bitcoin_block_heights"] == [875_432]
    assert "NO promete verificación offline de Bitcoin" in info_comp["what_it_proves"]

    # Controles negativos OTS
    assert inspeccionar_ots(b"not-an-ots-file", digest_hex)["status"] == ESTADO_OTS_INVALIDA
    assert inspeccionar_ots(ots_pend, sha256_bytes(b"otro"))["status"] == ESTADO_OTS_INVALIDA
    assert inspeccionar_ots(ots_pend[:-3], digest_hex)["status"] == ESTADO_OTS_INVALIDA
    assert inspeccionar_ots(ots_pend + b"\x00", digest_hex)["status"] == ESTADO_OTS_INVALIDA


# ── 3. Envolvente no circular (*_sellado.zip) y CLI scripts/verify_sello.py ──


@pytest.mark.skipif(not HAS_OPENSSL, reason="OpenSSL CLI no disponible en PATH")
def test_envolvente_no_circular_dossier_intacto_cli_y_controles_negativos(tmp_path: Path):
    pki = _generar_pki_tsa(tmp_path, con_eku_timestamping=True)
    dossier_bytes = _construir_dossier_zip_valido_minimo()
    dossier_sha = sha256_bytes(dossier_bytes)

    req_der, nonce = construir_timestamp_req(dossier_sha, policy_oid="1.2.3.4.1", cert_req=True)
    tsr_bytes = _emitir_tsr_con_openssl(pki, req_der, tmp_path)
    chain_pem = extraer_cadena_pem_de_tsr(tsr_bytes)
    ots_bytes = construir_ots_desde_respuestas(
        dossier_sha, [_construir_rama_ots_pendiente("https://a.pool.opentimestamps.org")]
    )

    envelope_bytes, sello = construir_envolvente_sellado(
        dossier_zip_bytes=dossier_bytes,
        artifact_name="caso-test-sellado.zip",
        tsa_result={
            "method": "rfc3161",
            "status": "complete",
            "tsa_url": "https://timestamp.digicert.com",
            "tsa_subject": "CN=MolDesign Test TSA Signer",
            "gen_time": datetime.now(UTC).isoformat(),
            "policy_oid": "1.2.3.4.1",
            "nonce": nonce,
            "tsr_bytes": tsr_bytes,
            "chain_pem": chain_pem,
        },
        ots_result={
            "method": "opentimestamps",
            "status": "pending",
            "calendars": ["https://a.pool.opentimestamps.org"],
            "ots_bytes": ots_bytes,
        },
    )
    assert sello["scientific_endorsement"] is False
    assert sello["artifact"]["sha256"] == dossier_sha
    assert sello["artifact"]["package_content_sha256"] is not None

    # No circularidad: el dossier.zip interno es BIT A BIT idéntico y está en ZIP_STORED
    with zipfile.ZipFile(io.BytesIO(envelope_bytes), "r") as zf:
        info_dossier = zf.getinfo("caso-test-sellado_sellado/caso-test-sellado.zip")
        assert info_dossier.compress_type == zipfile.ZIP_STORED
        assert zf.read(info_dossier.filename) == dossier_bytes

    ver = verificar_envolvente_bytes(
        envelope_bytes,
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
        verificar_dossier_interno=True,
    )
    assert ver["valid"] is True
    assert ver["dossier_check"]["checked"] is True
    assert ver["dossier_check"]["valid"] is True
    estados = {s["method"]: s["status"] for s in ver["seals"]}
    assert estados["rfc3161"] == ESTADO_TSA_VALIDA
    assert estados["opentimestamps"] == ESTADO_OTS_PENDIENTE

    # CLI scripts/verify_sello.py -> exit 0 y JSON consistente
    env_path = tmp_path / "caso-test-sellado_sellado.zip"
    env_path.write_bytes(envelope_bytes)
    cli_ok = subprocess.run(
        [
            sys.executable,
            str(VERIFY_SELLO_CLI),
            str(env_path),
            "--trust-roots",
            str(pki["ca_path"]),
            "--json",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert cli_ok.returncode == 0, cli_ok.stderr
    cli_data = json.loads(cli_ok.stdout)
    assert cli_data["valid"] is True
    assert cli_data["dossier_check"]["valid"] is True

    # Control negativo: alterar 1 byte del dossier.zip interno -> falla verificador y CLI (exit 1)
    tampered_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(envelope_bytes), "r") as zin, zipfile.ZipFile(tampered_buf, "w") as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename.endswith("caso-test-sellado.zip"):
                data = data + b"X"
            zout.writestr(item, data)
    tampered_path = tmp_path / "tampered_sellado.zip"
    tampered_path.write_bytes(tampered_buf.getvalue())

    ver_bad = verificar_envolvente_bytes(
        tampered_buf.getvalue(),
        trust_roots_pem=pki["ca_pem"],  # type: ignore[arg-type]
    )
    assert ver_bad["valid"] is False
    cli_bad = subprocess.run(
        [sys.executable, str(VERIFY_SELLO_CLI), str(tampered_path), "--trust-roots", str(pki["ca_path"])],
        capture_output=True,
        text=True,
        check=False,
    )
    assert cli_bad.returncode == 1

    # Control negativo: zip-slip en el envolvente exterior -> rechazado antes de leer
    slip_buf = io.BytesIO()
    with zipfile.ZipFile(slip_buf, "w") as zslip:
        zslip.writestr("../escape.txt", b"boom")
    res_slip = verificar_envolvente_bytes(slip_buf.getvalue())
    assert res_slip["valid"] is False
    assert any("insegura" in e.lower() for e in res_slip["errors"])


# ── 4. Consentimiento de red y veto MOLDESIGN_OFFLINE=1 ──────────────────────


def test_sellado_respeta_consentimiento_red_y_veto_offline(tmp_path: Path, monkeypatch):
    from services import provider_config_store as store

    secreto = tmp_path / "secret_key"
    secreto.write_text("b" * 64, encoding="utf-8")
    monkeypatch.setattr(store, "_STORE_DIR", tmp_path)
    monkeypatch.setattr(store, "_STORE_FILE", tmp_path / "provider_config.json")
    monkeypatch.setattr(store, "_SECRET_KEY_FILE", secreto)
    monkeypatch.delenv("MOLDESIGN_OFFLINE", raising=False)

    # Si httpx.Client llegara a instanciarse, el test falla de inmediato.
    import httpx

    def _prohibido(*_a, **_kw):
        raise AssertionError("No debía abrir ninguna conexión HTTP sin consentimiento")

    monkeypatch.setattr(httpx, "Client", _prohibido)

    uid = str(uuid.uuid4())
    digest = sha256_bytes(b"sin-permiso")

    with pytest.raises(red.SalidaNoAutorizada):
        solicitar_sello_tsa(digest, user_id=uid)
    with pytest.raises(red.SalidaNoAutorizada):
        solicitar_sello_ots(digest, user_id=uid)

    # Incluso con permiso otorgado, MOLDESIGN_OFFLINE=1 veta ambas capas
    red.otorgar("tsa-digicert", user_id=uid)
    red.otorgar("ots-a-pool", user_id=uid)
    red.otorgar("ots-b-pool", user_id=uid)
    monkeypatch.setenv("MOLDESIGN_OFFLINE", "1")

    with pytest.raises(red.SalidaNoAutorizada):
        solicitar_sello_tsa(digest, user_id=uid)
    with pytest.raises(red.SalidaNoAutorizada):
        solicitar_sello_ots(digest, user_id=uid)


# ── 5. SQLite v32, persistencia por artifact_sha256, API y PDF Solana ────────


@pytest.mark.asyncio
async def test_sqlite_v32_migracion_y_persistencia_por_hash(tmp_path: Path, monkeypatch):
    assert db_mod.SCHEMA_VERSION == 32

    # Crear base simulada v31 previa sin evidence_seals
    db_path = tmp_path / "moldesign_local.db"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE schema_meta (schema_version INTEGER NOT NULL, applied_at TEXT NOT NULL)")
        conn.execute("INSERT INTO schema_meta VALUES (31, '2026-12-24T00:00:00Z')")

    monkeypatch.setattr(
        db_mod,
        "get_settings",
        lambda: SimpleNamespace(local_data_dir=str(tmp_path), db_echo_sql=False),
    )
    await db_mod.reset_engine()
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")
    db_mod.set_engine(engine)
    try:
        await db_mod.create_all_tables()
        with sqlite3.connect(db_path) as conn:
            ver = conn.execute("SELECT schema_version FROM schema_meta").fetchone()[0]
            tbl = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='evidence_seals'"
            ).fetchone()
        assert ver == 32
        assert tbl == ("evidence_seals",)

        # Persistir en local_storage aislado y consultar por artifact_sha256
        from utils import local_storage

        storage_root = tmp_path / "storage"
        storage_root.mkdir(parents=True, exist_ok=True)
        monkeypatch.setattr(local_storage, "data_dir", lambda: storage_root)
        Session = async_sessionmaker(engine, expire_on_commit=False)
        sha = sha256_bytes(b"paquete-contenido")
        ots_pend = construir_ots_desde_respuestas(
            sha, [_construir_rama_ots_pendiente("https://a.pool.opentimestamps.org")]
        )
        async with Session() as db:
            fila = await registrar_sello(
                db,
                user_id=None,
                molecule_id=uuid.uuid4(),
                task_id="task-xyz",
                artifact_name="caso.zip",
                artifact_sha256=sha,
                artifact_size=1234,
                package_content_sha256=sha256_bytes(b"checksums"),
                method="opentimestamps",
                status="pending",
                proof_bytes=ots_pend,
                proof_ext="ots",
                metadata={"calendars": ["https://a.pool.opentimestamps.org"]},
            )
            await db.commit()

            encontrados = await buscar_sellos_por_hash(db, sha)
            assert len(encontrados) == 1
            assert encontrados[0].id == fila.id
            assert encontrados[0].artifact_sha256 == sha
            assert await local_storage.read_bytes(encontrados[0].proof_path) == ots_pend

            # En modo offline, el auto-upgrade al arrancar no sale a red y devuelve 0
            monkeypatch.setenv("MOLDESIGN_OFFLINE", "1")
            assert await intentar_actualizar_ots_pendientes(db) == 0
    finally:
        await db_mod.reset_engine()


def test_endpoints_sellado_health_y_validaciones():
    from api.main import app

    client = TestClient(app)
    h = client.get("/sellado/health")
    assert h.status_code == 200
    body = h.json()
    assert len(body["destinos"]) == 4
    servicios = {d["servicio"] for d in body["destinos"]}
    assert servicios == {"tsa-digicert", "tsa-freetsa", "ots-a-pool", "ots-b-pool"}
    assert "No acredita autoría" in body["honesty_notice"]

    bad = client.get("/sellado/por-hash/no-es-sha256")
    assert bad.status_code == 422


def test_pdf_solana_omite_fila_muerta_hash_del_registro_cuando_vacio(monkeypatch):
    """Cierre auditoría §4.3.5: si blockchain_hash es None, el PDF no imprime «Hash del Registro: N/A»."""
    from core.models import EvaluationResultORM, MoleculeORM, TargetORM
    from services.blockchain import pdf_generator

    capturados: list[str] = []
    orig_paragraph = pdf_generator._ReportLabParagraph

    def _spy_paragraph(text, *args, **kwargs):
        capturados.append(str(text))
        return orig_paragraph(text, *args, **kwargs)

    monkeypatch.setattr(pdf_generator, "_ReportLabParagraph", _spy_paragraph)

    target = TargetORM(
        pdb_id="8T69", name="VMAT2", chain="A",
        grid_center_x=1.0, grid_center_y=2.0, grid_center_z=3.0, is_private=False,
    )
    mol = MoleculeORM(smiles="CCO", name="MolTest", smiles_hash="a" * 64)
    mol.target = target

    eval_sin_hash = EvaluationResultORM(
        molecule_id=uuid.uuid4(),
        affinity_kcal=-6.5,
        total_score=72.0,
        blockchain_tx_id="5TestSolanaTxSignature1234567890",
        blockchain_hash=None,
        evaluated_at=datetime.now(UTC),
    )
    pdf_buf = pdf_generator.generate_certificate_pdf(mol, eval_sin_hash, target_name=target.name)
    assert pdf_buf.getvalue().startswith(b"%PDF-")
    texto_sin = "\n".join(capturados)
    assert "5TestSolanaTxSignature1234567890" in texto_sin
    assert "Hash del Registro:" not in texto_sin

    capturados.clear()
    eval_con_hash = EvaluationResultORM(
        molecule_id=uuid.uuid4(),
        affinity_kcal=-6.5,
        total_score=72.0,
        blockchain_tx_id="5TestSolanaTxSignature1234567890",
        blockchain_hash="deadbeef" * 8,
        evaluated_at=datetime.now(UTC),
    )
    pdf_buf2 = pdf_generator.generate_certificate_pdf(mol, eval_con_hash, target_name=target.name)
    assert pdf_buf2.getvalue().startswith(b"%PDF-")
    texto_con = "\n".join(capturados)
    assert "Hash del Registro:" in texto_con
    assert "deadbeef" in texto_con
