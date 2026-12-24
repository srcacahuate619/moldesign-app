"""Constantes y verificación compartidas del staging de Open Babel (Windows y Linux).

Unifica la muestra de prueba PDBQT→SDF, el cálculo SHA-256, la serialización del
manifiesto y la puerta G6 (el binario staged debe responder la versión declarada
`3.1.0` a `obabel -V` y convertir PDBQT→SDF a un SDF V2000 válido).
"""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

SCHEMA_VERSION = 1
VERSION_REPORTADA = "3.1.0"

MUESTRA_PDBQT = "\n".join(
    [
        "ROOT",
        "ATOM      1  C   UNL     1       0.000   0.000   0.000  1.00  0.00     0.000 C ",
        "ATOM      2  C   UNL     1       1.520   0.000   0.000  1.00  0.00     0.000 C ",
        "ATOM      3  O   UNL     1       2.100   1.080   0.000  1.00  0.00    -0.270 OA",
        "ENDROOT",
        "TORSDOF 0",
        "",
    ]
)


def sha256(ruta: Path) -> str:
    digest = hashlib.sha256()
    with ruta.open("rb") as handle:
        for bloque in iter(lambda: handle.read(1 << 20), b""):
            digest.update(bloque)
    return digest.hexdigest()


def serializar(manifiesto: dict) -> str:
    return json.dumps(manifiesto, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def verificar_conversion_real(
    exe: Path,
    *,
    env: dict[str, str] | None = None,
    version_esperada: str = VERSION_REPORTADA,
) -> str:
    """Ejecuta una conversión real PDBQT→SDF y exige la puerta G6 (`obabel -V`).

    No se da por buena una copia de archivos: si el binario no convierte una
    molécula o no responde la versión declarada, el staging aborta.
    """
    import tempfile

    with tempfile.TemporaryDirectory(prefix="ob-stage-") as tmp:
        entrada = Path(tmp) / "in.pdbqt"
        salida = Path(tmp) / "out.sdf"
        entrada.write_text(MUESTRA_PDBQT, encoding="utf-8")
        proceso = subprocess.run(
            [str(exe), "-ipdbqt", str(entrada), "-osdf", "-O", str(salida)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=60,
        )
        if proceso.returncode != 0 or not salida.is_file():
            raise SystemExit(
                "El Open Babel staged no convierte PDBQT→SDF:\n"
                f"  exit={proceso.returncode}\n  stderr={proceso.stderr[-800:]}"
            )
        texto = salida.read_text(encoding="utf-8", errors="replace")
    if "$$$$" not in texto or "V2000" not in texto:
        raise SystemExit("El SDF producido por el Open Babel staged no es válido.")

    version = subprocess.run(
        [str(exe), "-V"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=30,
    )
    reportada = (version.stdout or version.stderr).strip()
    if version_esperada not in reportada:
        raise SystemExit(
            f"El binario staged contesta {reportada!r}, no la versión declarada "
            f"{version_esperada!r}. Actualiza VERSION_REPORTADA sólo si de verdad "
            "cambió el programa."
        )
    return reportada
