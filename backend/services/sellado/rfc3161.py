"""Sellado y verificación 100 % offline RFC 3161 (Time-Stamp Protocol, .tsr).

Dependencias:
- ``asn1crypto`` (MIT, puro Python) para construir ``TimeStampReq`` y parsear
  ``TimeStampResp`` / CMS ``SignedData`` / ``TSTInfo``.
- ``cryptography`` (Apache-2.0 OR BSD-3-Clause, ya embebida) para verificar
  criptográficamente firmas RSA/ECDSA, cadenas X.509, vigencia en ``genTime``
  y ExtendedKeyUsage ``id-kp-timeStamping`` (1.3.6.1.5.5.7.3.8).

Toda salida de red pasa obligatoriamente por ``services.red.exigir_permiso``
(0 cambios de CSP, respeto absoluto a ``MOLDESIGN_OFFLINE=1``).
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime
from typing import Any

from asn1crypto import algos, cms, core, tsp
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa

from services import red
from services.sellado.contrato import (
    AVISO_METADATOS_TSA,
    AVISO_TERMINOS_TSA,
    ESTADO_TSA_ERROR,
    ESTADO_TSA_INVALIDA,
    ESTADO_TSA_SIN_CADENA,
    ESTADO_TSA_VALIDA,
)

#: OID estándar RFC 3161 para ExtendedKeyUsage de autoridad de sellado temporal.
OID_EKU_TIMESTAMPING = x509.ObjectIdentifier("1.3.6.1.5.5.7.3.8")
#: OID estándar del contenido encapsulado TSTInfo (1.2.840.113549.1.9.16.1.4).
OID_ID_CT_TSTINFO = "1.2.840.113549.1.9.16.1.4"
#: Límite de tamaño máximo aceptado en respuesta TSA (256 KiB).
MAX_TSR_BYTES = 262_144

#: TSAs públicas predeterminadas (comodidad; sus condiciones son del usuario).
DEFAULT_TSA_URL = "https://timestamp.digicert.com"
FREETSA_URL = "https://freetsa.org/tsr"


def _validar_hex_sha256(digest_hex: str) -> bytes:
    limpio = digest_hex.strip().lower()
    if len(limpio) != 64:
        raise ValueError(f"Se esperaba un SHA-256 hexadecimal de 64 caracteres, recibido len={len(limpio)}.")
    try:
        return bytes.fromhex(limpio)
    except ValueError as exc:
        raise ValueError("El digest SHA-256 no es hexadecimal válido.") from exc


def construir_timestamp_req(
    artifact_sha256_hex: str,
    *,
    nonce: int | None = None,
    policy_oid: str | None = None,
    cert_req: bool = True,
) -> tuple[bytes, int]:
    """Construye un ``TimeStampReq`` DER RFC 3161 (SHA-256 + nonce de 64 bits)."""
    digest = _validar_hex_sha256(artifact_sha256_hex)
    usado_nonce = secrets.randbits(63) if nonce is None else int(nonce)
    body: dict[str, Any] = {
        "version": 1,
        "message_imprint": tsp.MessageImprint(
            {
                "hash_algorithm": algos.DigestAlgorithm({"algorithm": "sha256"}),
                "hashed_message": digest,
            }
        ),
        "nonce": usado_nonce,
        "cert_req": bool(cert_req),
    }
    if policy_oid:
        body["req_policy"] = tsp.ObjectIdentifier(policy_oid)
    req = tsp.TimeStampReq(body)
    return req.dump(), usado_nonce


def extraer_cadena_pem_de_tsr(tsr_bytes: bytes) -> bytes | None:
    """Extrae los certificados X.509 embebidos en el ``SignedData`` del ``.tsr`` en formato PEM."""
    try:
        resp = tsp.TimeStampResp.load(tsr_bytes)
        token = resp["time_stamp_token"]
        if token is None or token.native is None:
            return None
        signed_data = token["content"]
        certs = signed_data["certificates"]
        if certs is None:
            return None
        bloques: list[bytes] = []
        for choice in certs:
            if choice.name == "certificate":
                cert_der = choice.chosen.dump()
                cert = x509.load_der_x509_certificate(cert_der)
                bloques.append(cert.public_bytes(serialization.Encoding.PEM))
        return b"".join(bloques) if bloques else None
    except Exception:  # noqa: BLE001
        return None


def _hash_alg_from_name(name: str):
    mapa = {
        "sha256": hashes.SHA256(),
        "sha384": hashes.SHA384(),
        "sha512": hashes.SHA512(),
    }
    if name not in mapa:
        raise ValueError(f"Algoritmo de hash no admitido en firma RFC 3161: {name!r}.")
    return mapa[name]


def _cargar_certificados_pem(pem_bytes: bytes | None) -> list[x509.Certificate]:
    if not pem_bytes:
        return []
    return list(x509.load_pem_x509_certificates(pem_bytes))


def _buscar_cert_firmante(
    signer_info: cms.SignerInfo,
    certs: list[x509.Certificate],
) -> x509.Certificate | None:
    sid = signer_info["sid"]
    if sid.name == "issuer_and_serial_number":
        serial = int(sid.chosen["serial_number"].native)
        for cert in certs:
            if cert.serial_number == serial:
                return cert
    elif sid.name == "subject_key_identifier":
        ski_bytes = bytes(sid.chosen.native)
        for cert in certs:
            try:
                ext = cert.extensions.get_extension_for_class(x509.SubjectKeyIdentifier)
                if ext.value.digest == ski_bytes:
                    return cert
            except x509.ExtensionNotFound:
                continue
    return certs[0] if len(certs) == 1 else None


def _verificar_firma_cms(
    cert: x509.Certificate,
    signed_attrs_der: bytes,
    signature: bytes,
    digest_alg_name: str,
    sig_alg_name: str,
) -> None:
    hash_alg = _hash_alg_from_name(digest_alg_name)
    pub = cert.public_key()
    if isinstance(pub, rsa.RSAPublicKey):
        if "pss" in sig_alg_name.lower():
            pub.verify(
                signature,
                signed_attrs_der,
                padding.PSS(mgf=padding.MGF1(hash_alg), salt_length=padding.PSS.AUTO),
                hash_alg,
            )
        else:
            pub.verify(signature, signed_attrs_der, padding.PKCS1v15(), hash_alg)
    elif isinstance(pub, ec.EllipticCurvePublicKey):
        pub.verify(signature, signed_attrs_der, ec.ECDSA(hash_alg))
    else:
        raise ValueError(f"Tipo de clave pública no soportado en certificado TSA: {type(pub).__name__}")


def _cert_vigente_en(cert: x509.Certificate, momento: datetime) -> bool:
    nb = cert.not_valid_before_utc
    na = cert.not_valid_after_utc
    if momento.tzinfo is None:
        momento = momento.replace(tzinfo=UTC)
    return nb <= momento <= na


def _verificar_cadena_hasta_raiz(
    hoja: x509.Certificate,
    intermedios: list[x509.Certificate],
    raices: list[x509.Certificate],
    gen_time: datetime,
) -> tuple[bool, str, str | None]:
    """Verifica la cadena X.509 desde ``hoja`` hasta una raíz en ``raices`` en ``gen_time``."""
    if not raices:
        return False, "No se proporcionaron certificados raíz de confianza.", None

    # Comprobar EKU timestamping en el firmante
    try:
        eku = hoja.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
        if OID_EKU_TIMESTAMPING not in eku:
            return False, "El certificado firmante no declara ExtendedKeyUsage id-kp-timeStamping.", None
    except x509.ExtensionNotFound:
        return False, "El certificado firmante carece de extensión ExtendedKeyUsage.", None

    if not _cert_vigente_en(hoja, gen_time):
        return False, "El certificado firmante no estaba vigente en genTime.", None

    raices_por_fp = {r.fingerprint(hashes.SHA256()).hex(): r for r in raices}
    candidatos = list(intermedios) + list(raices)

    actual = hoja
    visitados: set[str] = {actual.fingerprint(hashes.SHA256()).hex()}
    for _ in range(8):
        fp_actual = actual.fingerprint(hashes.SHA256()).hex()
        if fp_actual in raices_por_fp:
            # Raíz de confianza alcanzada (también cubre TSA autofirmada confiable explícita)
            if actual is not hoja:
                try:
                    bc = actual.extensions.get_extension_for_class(x509.BasicConstraints).value
                    if not bc.ca:
                        return False, "El certificado raíz no tiene BasicConstraints CA=True.", None
                except x509.ExtensionNotFound:
                    return False, "El certificado raíz carece de BasicConstraints.", None
            return True, "Cadena X.509 verificada hasta raíz de confianza.", fp_actual

        emisor_encontrado = None
        for cand in candidatos:
            fp_cand = cand.fingerprint(hashes.SHA256()).hex()
            if cand.subject != actual.issuer:
                continue
            if fp_cand in visitados and fp_cand not in raices_por_fp:
                continue
            try:
                actual.verify_directly_issued_by(cand)
            except Exception:  # noqa: BLE001
                continue
            if not _cert_vigente_en(cand, gen_time):
                return False, "Un certificado de la cadena no estaba vigente en genTime.", None
            try:
                bc = cand.extensions.get_extension_for_class(x509.BasicConstraints).value
                if not bc.ca:
                    continue
            except x509.ExtensionNotFound:
                continue
            try:
                ku = cand.extensions.get_extension_for_class(x509.KeyUsage).value
                if not ku.key_cert_sign:
                    continue
            except x509.ExtensionNotFound:
                pass
            emisor_encontrado = cand
            break

        if emisor_encontrado is None:
            return False, "La cadena no alcanza ninguna raíz de confianza proporcionada.", None
        fp_emisor = emisor_encontrado.fingerprint(hashes.SHA256()).hex()
        if fp_emisor in raices_por_fp:
            return True, "Cadena X.509 verificada hasta raíz de confianza.", fp_emisor
        visitados.add(fp_emisor)
        actual = emisor_encontrado

    return False, "La cadena X.509 excedió la profundidad máxima permitida.", None


def verificar_tsr_offline(
    tsr_bytes: bytes,
    artifact_sha256_hex: str,
    *,
    trust_roots_pem: bytes | None = None,
    extra_certs_pem: bytes | None = None,
    expected_nonce: int | None = None,
    expected_policy_oid: str | None = None,
) -> dict[str, Any]:
    """Verifica 100 % offline un ``TimeStampResp`` DER contra ``artifact_sha256_hex``."""
    try:
        expected_digest = _validar_hex_sha256(artifact_sha256_hex)
    except ValueError as exc:
        return {"status": ESTADO_TSA_INVALIDA, "valid": False, "reason": str(exc)}

    if not tsr_bytes or len(tsr_bytes) > MAX_TSR_BYTES:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "Respuesta TSR vacía o mayor al límite permitido.",
        }

    try:
        resp = tsp.TimeStampResp.load(tsr_bytes)
        pki_status = resp["status"]["status"].native
        if pki_status not in ("granted", "granted_with_mods"):
            return {
                "status": ESTADO_TSA_INVALIDA,
                "valid": False,
                "reason": f"La TSA rechazó la solicitud (status={pki_status}).",
            }
        token = resp["time_stamp_token"]
        if token is None or token["content_type"].native != "signed_data":
            return {
                "status": ESTADO_TSA_INVALIDA,
                "valid": False,
                "reason": "El TimeStampResp no contiene un token CMS SignedData válido.",
            }
        signed_data = token["content"]
        encap = signed_data["encap_content_info"]
        ct = encap["content_type"].dotted
        if ct != OID_ID_CT_TSTINFO:
            return {
                "status": ESTADO_TSA_INVALIDA,
                "valid": False,
                "reason": f"Tipo de contenido encapsulado inesperado: {ct}.",
            }
        # RFC 5652 §5.4: messageDigest se calcula sobre los octetos exactos del contenido
        # encapsulado (OCTET STRING), no sobre una re-codificación.
        raw_content = encap["content"].contents
        tst_der = bytes(raw_content) if raw_content else bytes(encap["content"].parsed.dump())
        tst_info = tsp.TSTInfo.load(tst_der)
    except Exception as exc:  # noqa: BLE001
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": f"ASN.1 / CMS malformado en .tsr: {exc}",
        }

    # 1. Comprobar messageImprint == SHA-256(artifact)
    imprint = tst_info["message_imprint"]
    hash_alg_name = imprint["hash_algorithm"]["algorithm"].native
    hashed_msg = bytes(imprint["hashed_message"].native)
    if hash_alg_name != "sha256" or hashed_msg != expected_digest:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El messageImprint del sello TSA no coincide con el SHA-256 del artefacto.",
            "hash_alg": hash_alg_name,
        }

    # 2. Comprobar nonce y policy si fueron exigidos
    nonce_val = tst_info["nonce"].native
    if expected_nonce is not None and nonce_val != expected_nonce:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El nonce del sello TSA no coincide con el enviado.",
        }
    policy_oid = tst_info["policy"].dotted
    if expected_policy_oid and policy_oid != expected_policy_oid:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": f"Política TSA inesperada: {policy_oid} != {expected_policy_oid}.",
        }

    gen_time: datetime = tst_info["gen_time"].native
    if gen_time.tzinfo is None:
        gen_time = gen_time.replace(tzinfo=UTC)

    # 3. Recolectar certificados (embebidos + extra)
    certs_embebidos: list[x509.Certificate] = []
    if signed_data["certificates"] is not None:
        for choice in signed_data["certificates"]:
            if choice.name == "certificate":
                certs_embebidos.append(x509.load_der_x509_certificate(choice.chosen.dump()))
    certs_extra = _cargar_certificados_pem(extra_certs_pem)
    todos_certs = certs_embebidos + certs_extra

    signer_infos = signed_data["signer_infos"]
    if not signer_infos or len(signer_infos) < 1:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El token CMS carece de SignerInfo.",
        }
    si = signer_infos[0]
    signer_cert = _buscar_cert_firmante(si, todos_certs)
    if signer_cert is None:
        return {
            "status": ESTADO_TSA_SIN_CADENA,
            "valid": False,
            "reason": "El .tsr no incluye el certificado firmante ni se suministró en la cadena.",
            "gen_time": gen_time.isoformat(),
            "policy_oid": policy_oid,
            "hash_alg": hash_alg_name,
        }

    # 4. Comprobar signedAttrs (contentType + messageDigest) y firma criptográfica CMS
    signed_attrs = si["signed_attrs"]
    if signed_attrs is None or len(signed_attrs) == 0:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El SignerInfo del sello TSA carece de signedAttrs.",
        }

    digest_alg_name = si["digest_algorithm"]["algorithm"].native
    sig_alg_name = si["signature_algorithm"]["algorithm"].native
    signature = bytes(si["signature"].native)

    msg_digest_attr: bytes | None = None
    ct_attr: str | None = None
    for attr in signed_attrs:
        atype = attr["type"].native
        if atype == "message_digest":
            msg_digest_attr = bytes(attr["values"][0].native)
        elif atype == "content_type":
            ct_attr = attr["values"][0].dotted

    if ct_attr != OID_ID_CT_TSTINFO:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El atributo firmado contentType no corresponde a id-ct-TSTInfo.",
        }

    try:
        esperado_md = hashlib.new(digest_alg_name, tst_der).digest()
    except ValueError as exc:
        return {"status": ESTADO_TSA_INVALIDA, "valid": False, "reason": str(exc)}

    if msg_digest_attr != esperado_md:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "El messageDigest firmado no coincide con el contenido TSTInfo.",
        }

    # Regla CMS (RFC 5652 §5.4): re-etiquetar signedAttrs (EXPLICIT SET OF, tag 0x31)
    # conservando el orden y los bytes DER exactos que firmó la TSA.
    raw_signed_attrs = bytes(signed_attrs.dump())
    if not raw_signed_attrs:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": "signedAttrs vacío tras decodificar.",
        }
    signed_attrs_der = b"\x31" + raw_signed_attrs[1:]

    try:
        _verificar_firma_cms(signer_cert, signed_attrs_der, signature, digest_alg_name, sig_alg_name)
    except (InvalidSignature, ValueError) as exc:
        return {
            "status": ESTADO_TSA_INVALIDA,
            "valid": False,
            "reason": f"Firma criptográfica CMS inválida: {exc}",
        }

    # 5. Verificar cadena X.509 hasta raíces confiables (sin confianza ciega en el token)
    raices = _cargar_certificados_pem(trust_roots_pem)
    cadena_ok, motivo_cadena, root_fp = _verificar_cadena_hasta_raiz(
        signer_cert, todos_certs, raices, gen_time
    )
    subject = signer_cert.subject.rfc4514_string()
    if not cadena_ok:
        return {
            "status": ESTADO_TSA_SIN_CADENA if not raices else ESTADO_TSA_INVALIDA,
            "valid": False,
            "signature_cryptographically_valid": True,
            "reason": motivo_cadena,
            "gen_time": gen_time.isoformat(),
            "policy_oid": policy_oid,
            "tsa_subject": subject,
            "hash_alg": hash_alg_name,
        }

    return {
        "status": ESTADO_TSA_VALIDA,
        "valid": True,
        "signature_cryptographically_valid": True,
        "gen_time": gen_time.isoformat(),
        "policy_oid": policy_oid,
        "tsa_subject": subject,
        "hash_alg": hash_alg_name,
        "root_fingerprint_sha256": root_fp,
        "what_it_proves": (
            f"La TSA ({subject}) firmó criptográficamente que este SHA-256 existía en "
            f"{gen_time.isoformat()}. No prueba autoría ni validez científica."
        ),
    }


def solicitar_sello_tsa(
    artifact_sha256_hex: str,
    tsa_url: str = DEFAULT_TSA_URL,
    *,
    user_id: str | None = None,
    policy_oid: str | None = None,
    timeout_s: float = 10.0,
) -> dict[str, Any]:
    """Solicita opt-in un sello RFC 3161 (.tsr) respetando ``services.red.exigir_permiso``."""
    import httpx

    red.exigir_permiso(tsa_url, user_id)
    req_der, nonce = construir_timestamp_req(artifact_sha256_hex, policy_oid=policy_oid, cert_req=True)

    try:
        with httpx.Client(timeout=timeout_s, follow_redirects=False) as client:
            resp = client.post(
                tsa_url,
                content=req_der,
                headers={
                    "Content-Type": "application/timestamp-query",
                    "Accept": "application/timestamp-reply",
                },
            )
            resp.raise_for_status()
            tsr_bytes = resp.content
    except Exception as exc:  # noqa: BLE001
        return {
            "method": "rfc3161",
            "status": ESTADO_TSA_ERROR,
            "tsa_url": tsa_url,
            "error": f"No se pudo obtener sello RFC 3161: {type(exc).__name__}",
        }

    if len(tsr_bytes) > MAX_TSR_BYTES:
        return {
            "method": "rfc3161",
            "status": ESTADO_TSA_ERROR,
            "tsa_url": tsa_url,
            "error": "La respuesta TSA superó el límite de tamaño permitido.",
        }

    chain_pem = extraer_cadena_pem_de_tsr(tsr_bytes)
    # Comprobar al menos que el messageImprint y la firma del token coinciden
    chequeo = verificar_tsr_offline(
        tsr_bytes,
        artifact_sha256_hex,
        trust_roots_pem=None,
        extra_certs_pem=chain_pem,
        expected_nonce=nonce,
        expected_policy_oid=policy_oid,
    )
    if chequeo.get("status") == ESTADO_TSA_INVALIDA:
        return {
            "method": "rfc3161",
            "status": ESTADO_TSA_INVALIDA,
            "tsa_url": tsa_url,
            "error": chequeo.get("reason", "Respuesta TSA inválida."),
        }

    return {
        "method": "rfc3161",
        "status": "complete",
        "tsa_url": tsa_url,
        "tsa_subject": chequeo.get("tsa_subject"),
        "gen_time": chequeo.get("gen_time"),
        "policy_oid": chequeo.get("policy_oid"),
        "hash_alg": "sha256",
        "nonce": nonce,
        "tsr_bytes": tsr_bytes,
        "chain_pem": chain_pem,
        "metadata_leakage_notice": AVISO_METADATOS_TSA,
        "tsa_terms_notice": AVISO_TERMINOS_TSA,
        "what_it_proves": (
            f"La TSA firmó que este SHA-256 existía en {chequeo.get('gen_time')}. "
            "Verificable offline con `openssl ts -verify` y la cadena de confianza. "
            "No prueba autoría ni validez científica."
        ),
    }
