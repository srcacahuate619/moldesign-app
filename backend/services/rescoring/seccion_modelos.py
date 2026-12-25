"""Sección de modelos de rescoring y contrato seguro BYOM («Tus modelos»).

Espejo exacto de ``services/targets/seccion_catalogo.py`` para los modelos
aprendidos (XGBoost regresión, XGBoost clasificador, CL-GNN, GNN legacy):

- **verificado**: sólo entra si ``backend/data/modelos_verificados.json`` supera
  ``supera_el_protocolo_modelo`` con experimento ``GO`` sellado, SHA-256
  coincidente y contrato de características verificado. Nunca a mano.
- **tus_modelos** (BYOM): modelos aportados por el equipo del investigador
  sobre su propia serie congenérica. Por seguridad nunca se admite ``pickle``
  ni ``joblib`` (ejecución arbitraria de código); además, un modelo propio no
  puede recibir peso > 0 en el score sin superar el mismo protocolo sellado.
- **demostracion**: todos los modelos incluidos de fábrica sin respaldo
  externo ``GO`` vigente. Tienen peso 0 en el stacking de release M4 y se
  rotulan explícitamente como Demostración en interfaz, dossier y PDF.
"""

from __future__ import annotations

import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

from utils.logger import get_logger

log = get_logger(__name__)

DATOS = Path(__file__).resolve().parents[2] / "data"
RAIZ_REPO = Path(__file__).resolve().parents[3]
RUTA_MODELOS_VERIFICADOS = DATOS / "modelos_verificados.json"
RUTA_MANIFIESTO_RESCORING = RAIZ_REPO / "rescoring" / "artifacts" / "model-manifest.json"

SECCIONES_VALIDAS = frozenset({"verificado", "tus_modelos", "demostracion"})

#: Formatos admitidos para modelos externos BYOM (segunda opinión 2026-12-24 §3.2).
#: Nunca se admite deserialización de código arbitrario (pickle/joblib/dill/pt).
FORMATOS_BYOM_PERMITIDOS: dict[str, frozenset[str]] = {
    "xgboost": frozenset({"json", "ubj"}),
    "gnn": frozenset({"safetensors", "onnx"}),
}
FORMATOS_PROHIBIDOS = frozenset({"pkl", "pickle", "joblib", "dill", "pt", "pth", "ckpt"})

#: `safetensors` sólo guarda tensores de pesos, no el grafo de cómputo: exige una
#: arquitectura explícita y cerrada soportada por MolDesign. `onnx` lleva el grafo
#: y exige ejecución aislada en subproceso.
ARQUITECTURAS_GNN_SAFETENSORS_ADMITIDAS = frozenset({"gnn_v2_cl_v1"})

_HEX64 = re.compile(r"^[0-9a-f]{64}$")


def _es_sha256(valor: Any) -> bool:
    return isinstance(valor, str) and bool(_HEX64.match(valor.strip().lower()))


def _es_numero(valor: Any) -> bool:
    return isinstance(valor, (int, float)) and not isinstance(valor, bool)


def _es_entero(valor: Any) -> bool:
    return isinstance(valor, int) and not isinstance(valor, bool)


@lru_cache(maxsize=4)
def _leer_json(ruta: Path) -> dict[str, Any]:
    try:
        datos = json.loads(ruta.read_text(encoding="utf-8"))
        if not isinstance(datos, dict):
            raise ValueError("Se esperaba un objeto JSON")
        return datos
    except (OSError, ValueError) as exc:
        log.warning("seccion_modelos_json_ilegible", ruta=str(ruta), error=str(exc))
        return {}


def limpiar_cache() -> None:
    """Limpia la caché de lectura de registros (usado en pruebas)."""
    _leer_json.cache_clear()


def huella_contrato_features(
    nombres: list[str],
    *,
    tipos: list[str] | None = None,
    escala: str = "raw",
) -> str:
    """Calcula el SHA-256 canónico del contrato de características (orden + tipos + escala)."""
    payload = {
        "nombres": list(nombres),
        "tipos": list(tipos) if tipos is not None else ["float32"] * len(nombres),
        "escala": str(escala),
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def supera_el_protocolo_modelo(entrada: Any) -> bool:
    """¿La entrada acredita calibración sellada GO y contrato íntegro para promocionar?"""
    if not isinstance(entrada, dict):
        return False
    if not isinstance(entrada.get("model_id"), str) or not entrada["model_id"].strip():
        return False
    if not _es_sha256(entrada.get("model_sha256")):
        return False
    if not isinstance(entrada.get("experimento_id"), str) or not entrada["experimento_id"].strip():
        return False
    if entrada.get("decision") != "GO":
        return False

    formato = str(entrada.get("formato") or "").strip().lower()
    familia = str(entrada.get("familia_modelo") or "").strip().lower()
    if formato in FORMATOS_PROHIBIDOS or familia not in FORMATOS_BYOM_PERMITIDOS:
        return False
    if formato not in FORMATOS_BYOM_PERMITIDOS[familia]:
        return False

    condiciones = entrada.get("condiciones")
    if not (isinstance(condiciones, list) and all(isinstance(c, str) and c.strip() for c in condiciones)):
        return False

    contrato = entrada.get("contrato_features")
    if not isinstance(contrato, dict):
        return False
    if not (_es_entero(contrato.get("n_features")) and contrato["n_features"] > 0):
        return False
    if not _es_sha256(contrato.get("schema_sha256")):
        return False

    cal = entrada.get("calibracion")
    if not isinstance(cal, dict):
        return False
    if not (_es_entero(cal.get("n")) and cal["n"] > 0):
        return False
    if not (isinstance(cal.get("panel"), str) and cal["panel"].strip()):
        return False
    if not (isinstance(cal.get("endpoint"), str) and cal["endpoint"].strip()):
        return False

    ic95 = cal.get("ic95")
    if not (isinstance(ic95, list) and len(ic95) == 2 and all(_es_numero(v) for v in ic95)):
        return False

    if "rho" in cal and cal["rho"] is not None:
        rho = cal["rho"]
        if not _es_numero(rho):
            return False
        if not all(-1.0 <= float(v) <= 1.0 for v in (*ic95, rho)):
            return False
        if not (0.0 < float(ic95[0]) <= float(ic95[1])) or float(rho) <= 0.0:
            return False
        return True

    if "auc" in cal and cal["auc"] is not None:
        auc = cal["auc"]
        if not _es_numero(auc):
            return False
        if not all(0.0 <= float(v) <= 1.0 for v in (*ic95, auc)):
            return False
        if not (0.5 < float(ic95[0]) <= float(ic95[1])) or float(auc) <= 0.5:
            return False
        return True

    return False


def verificacion_del_modelo(
    model_id: str | None,
    model_sha256: str | None = None,
    *,
    ruta: Path | None = None,
) -> dict[str, Any] | None:
    """Devuelve la entrada verificada sólo si supera el protocolo y coincide el SHA-256."""
    clave = str(model_id or "").strip()
    if not clave:
        return None
    verificados = _leer_json(ruta or RUTA_MODELOS_VERIFICADOS).get("verificados")
    if not isinstance(verificados, dict):
        return None
    entrada = verificados.get(clave)
    if entrada is None:
        return None
    if not supera_el_protocolo_modelo(entrada):
        log.warning("modelo_verificado_sin_superar_protocolo", model_id=clave)
        return None
    if model_sha256 is not None:
        if not _es_sha256(model_sha256) or entrada["model_sha256"].lower() != model_sha256.strip().lower():
            log.warning("modelo_verificado_sha_distinto", model_id=clave)
            return None
    return entrada


def seccion_del_modelo(
    model_id: str | None,
    *,
    model_sha256: str | None = None,
    es_usuario: bool = False,
    ruta: Path | None = None,
) -> str:
    """Clasifica un modelo en ``verificado``, ``tus_modelos`` o ``demostracion``."""
    if verificacion_del_modelo(model_id, model_sha256, ruta=ruta) is not None:
        return "verificado"
    if es_usuario:
        return "tus_modelos"
    return "demostracion"


def validar_contrato_modelo_usuario(
    meta: Any,
    *,
    ruta_verificados: Path | None = None,
) -> list[str]:
    """Valida el contrato BYOM antes de admitir un modelo aportado por el usuario.

    Devuelve la lista de errores encontrados (vacía si cumple todo el contrato).
    """
    errores: list[str] = []
    if not isinstance(meta, dict):
        return ["El manifiesto de modelo propio debe ser un objeto JSON."]

    model_id = str(meta.get("model_id") or "").strip()
    if not model_id:
        errores.append("Falta `model_id` no vacío.")

    model_sha = meta.get("model_sha256")
    if not _es_sha256(model_sha):
        errores.append("Falta `model_sha256` válido (64 caracteres hexadecimales).")

    familia = str(meta.get("familia_modelo") or "").strip().lower()
    formato = str(meta.get("formato") or "").strip().lower()
    if formato in FORMATOS_PROHIBIDOS:
        errores.append(
            f"Formato `{formato}` prohibido por seguridad (deserialización de código arbitrario). "
            "Usa JSON/UBJ nativo para XGBoost o safetensors/ONNX para GNN."
        )
    elif familia not in FORMATOS_BYOM_PERMITIDOS:
        errores.append(f"Familia de modelo no admitida: `{familia}`. Admitidas: xgboost, gnn.")
    elif formato not in FORMATOS_BYOM_PERMITIDOS[familia]:
        permitidos = ", ".join(sorted(FORMATOS_BYOM_PERMITIDOS[familia]))
        errores.append(f"Formato `{formato}` no admitido para `{familia}`. Permitidos: {permitidos}.")

    if familia == "gnn" and formato == "safetensors":
        arquitectura = str(meta.get("arquitectura") or "").strip()
        if arquitectura not in ARQUITECTURAS_GNN_SAFETENSORS_ADMITIDAS:
            errores.append(
                "`safetensors` sólo guarda pesos y requiere una arquitectura registrada en MolDesign "
                f"({', '.join(sorted(ARQUITECTURAS_GNN_SAFETENSORS_ADMITIDAS))}). "
                "Para arquitecturas propias usa ONNX con ejecución aislada."
            )
    if familia == "gnn" and formato == "onnx":
        opset = meta.get("onnx_opset_version")
        if not (_es_entero(opset) and opset > 0):
            errores.append("Un modelo ONNX debe declarar `onnx_opset_version` entero positivo.")
        if meta.get("ejecucion_aislada") is not True:
            errores.append("Un modelo ONNX de terceros debe ejecutarse en subproceso aislado (`ejecucion_aislada: true`).")

    contrato = meta.get("contrato_features")
    if not isinstance(contrato, dict):
        errores.append("Falta `contrato_features` (nombres, orden estricto, escala y schema_sha256).")
    else:
        nombres = contrato.get("nombres")
        if not (isinstance(nombres, list) and nombres and all(isinstance(n, str) and n.strip() for n in nombres)):
            errores.append("`contrato_features.nombres` debe listar los nombres exactos de las características.")
        elif len(set(nombres)) != len(nombres):
            errores.append("`contrato_features.nombres` contiene características duplicadas.")
        else:
            tipos = contrato.get("tipos")
            escala = str(contrato.get("escala") or "").strip()
            if not escala:
                errores.append("`contrato_features.escala` es obligatoria (ej. raw, zscore, minmax).")
            esperado = huella_contrato_features(nombres, tipos=tipos, escala=escala or "raw")
            declarado = str(contrato.get("schema_sha256") or "").strip().lower()
            if not _es_sha256(declarado) or declarado != esperado:
                errores.append(
                    "`contrato_features.schema_sha256` no coincide con los nombres, tipos y escala declarados."
                )

    peso = meta.get("peso_en_score", 0.0)
    if _es_numero(peso) and float(peso) > 0.0:
        if verificacion_del_modelo(model_id, str(model_sha or ""), ruta=ruta_verificados) is None:
            errores.append(
                "Un modelo en `tus_modelos` no puede recibir peso > 0 en el score sin calibración "
                "propia sellada (experimento GO que supere el protocolo de verificación)."
            )

    return errores


def procedencia_modelos_incluidos() -> dict[str, dict[str, Any]]:
    """Lee el manifiesto de rescoring y devuelve procedencia + sección de los modelos incluidos."""
    manifiesto = _leer_json(RUTA_MANIFIESTO_RESCORING)
    modelos = manifiesto.get("models") if isinstance(manifiesto, dict) else None
    if not isinstance(modelos, dict):
        return {}

    mapa = {
        "regresor": "model_a_universal",
        "clasificador": "classifier_binder",
        "clgnn": "gnn_v2_cl",
        "selector_de_poses": "pose_selector_v06",
    }
    salida: dict[str, dict[str, Any]] = {}
    for rol, clave in mapa.items():
        info = modelos.get(clave)
        if not isinstance(info, dict):
            continue
        sha = info.get("sha256") if isinstance(info.get("sha256"), str) else None
        salida[rol] = {
            "model_id": clave,
            "model_sha256": sha,
            "file": info.get("file"),
            "seccion": seccion_del_modelo(clave, model_sha256=sha),
            "scientific_status": info.get("scientific_status"),
        }
    return salida
