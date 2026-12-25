#!/usr/bin/env python3
"""Verificador offline CLI para paquetes sellados MolDesign v1 (*_sellado.zip).

Uso:
    python scripts/verify_sello.py ruta/paquete_sellado.zip
    python scripts/verify_sello.py ruta/paquete_sellado.zip --trust-roots ca.pem --json

Códigos de salida:
    0  integridad del artefacto y sellos válidos/consistentes
    1  error de integridad o sello inválido/alterado
    2  argumentos o archivo no legible
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from services.sellado.verify import verificar_envolvente_archivo  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("envelope", type=Path, help="Ruta al archivo *_sellado.zip")
    parser.add_argument(
        "--trust-roots",
        type=Path,
        default=None,
        help="Archivo PEM con certificados raíz confiables para verificar RFC 3161 offline",
    )
    parser.add_argument("--json", action="store_true", help="Imprime el resultado en JSON")
    parser.add_argument(
        "--skip-dossier",
        action="store_true",
        help="Omite la verificación interna del dossier.zip (solo verifica SHA-256 y sellos)",
    )
    args = parser.parse_args(argv)

    if not args.envelope.is_file():
        print(f"ERROR: no existe {args.envelope}", file=sys.stderr)
        return 2
    if args.trust_roots is not None and not args.trust_roots.is_file():
        print(f"ERROR: no existe el almacén de raíces {args.trust_roots}", file=sys.stderr)
        return 2

    resultado = verificar_envolvente_archivo(
        args.envelope,
        trust_roots_path=args.trust_roots,
        verificar_dossier_interno=not args.skip_dossier,
    )

    if args.json:
        print(json.dumps(resultado, indent=2, ensure_ascii=False))
    else:
        estado = "VÁLIDO" if resultado["valid"] else "INVÁLIDO"
        print(f"[{estado}] {resultado.get('artifact_name') or args.envelope.name}")
        print(f"  SHA-256: {resultado.get('artifact_sha256') or 'N/A'}")
        for s in resultado.get("seals", []):
            print(f"  Sello ({s.get('method')}): {s.get('status')}")
            if s.get("gen_time"):
                print(f"    genTime: {s['gen_time']}")
            if s.get("bitcoin_block_heights"):
                print(f"    Bitcoin blocks (verificar con `ots verify`): {s['bitcoin_block_heights']}")
            if s.get("reason"):
                print(f"    motivo: {s['reason']}")
        for err in resultado.get("errors", []):
            print(f"  ERROR: {err}", file=sys.stderr)
        print(f"  Aviso: {resultado['honesty_notice']}")

    return 0 if resultado["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
