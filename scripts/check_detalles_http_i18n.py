"""Guardián AST en modo trinquete para detalles HTTP en castellano sin traducción EN (Eje 5B).

Inspecciona llamadas a ``HTTPException(...)`` (tanto ``detail=`` por keyword
como segundo argumento posicional), ``require_owned_molecule(forbidden_detail=...,
missing_detail=...)`` y ``JSONResponse(content={"detail": ...})`` en los routers
y capas de seguridad del backend.

Uso:
    python scripts/check_detalles_http_i18n.py --check
    python scripts/check_detalles_http_i18n.py --report
    python scripts/check_detalles_http_i18n.py --write
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from core.i18n_plantillas import traducir  # noqa: E402

BASELINE_PATH = ROOT / "docs" / "api" / "http-detail-i18n-baseline.json"

ES_DIACRITICS = re.compile(r"[áéíóúñÁÉÍÓÚÑ¿¡]")
ES_WORDS = re.compile(
    r"\b(?:el|la|los|las|de|del|que|con|sin|una|uno|por|para|se|no|es|en|al|este|esta|"
    r"estos|estas|como|sobre|entre|hasta|desde|donde|cuando|puede|pueden|debe|deben|"
    r"falta|faltan|existe|existen|supera|requiere|invalido|inválido|invalida|inválida|"
    r"encontrado|encontrada|disponible|autorizado|autorizada|permitido|permitida|"
    r"molécula|molecula|corrida|evaluación|evaluacion|receptor|archivo|usuario|sesión|sesion|"
    r"todavía|todavia|solo|sólo|máximo|maximo|ninguna|ningún|ningun|aun|aún|demasiados|intente)\b",
    re.IGNORECASE,
)
EN_WORDS = re.compile(
    r"\b(?:the|not|found|invalid|missing|required|cannot|must|failed|error|for|with|from|this|that)\b",
    re.IGNORECASE,
)


def archivos_objetivo(root: Path = ROOT) -> list[Path]:
    """Lista ordenada de módulos HTTP vigilados por el guardián."""
    rutas = sorted((root / "backend" / "api" / "routers").glob("*.py"))
    for extra in (
        root / "backend" / "chem" / "router.py",
        root / "backend" / "api" / "dependencies.py",
        root / "backend" / "api" / "rate_limiter.py",
        root / "backend" / "api" / "middleware.py",
    ):
        if extra.is_file():
            rutas.append(extra)
    return rutas


def parece_espanol(text: str) -> bool:
    """Heurística conservadora anti-falsos positivos para distinguir prosa en español."""
    if not text or len(text.strip()) < 4 or " " not in text.strip():
        return False
    if ES_DIACRITICS.search(text):
        return True
    hits = ES_WORDS.findall(text)
    if len(hits) >= 2:
        return True
    if len(hits) == 1 and hits[0].lower() not in {"no", "in", "on", "a", "de"}:
        if not EN_WORDS.search(text):
            return True
    return False


def extraer_literal_o_plantilla(node: ast.AST) -> tuple[str, str, str] | None:
    """Devuelve ``(tipo, texto_normalizado, muestra_con_valores)`` o ``None`` si es dinámico."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return ("const", node.value, node.value)
    if isinstance(node, ast.JoinedStr):
        parts_norm: list[str] = []
        parts_sample: list[str] = []
        idx = 1
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                parts_norm.append(value.value)
                parts_sample.append(value.value)
            else:
                parts_norm.append(f"{{n{idx}}}")
                parts_sample.append(f"SAMPLEVAL{idx}")
                idx += 1
        return ("fstring", "".join(parts_norm), "".join(parts_sample))
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left = extraer_literal_o_plantilla(node.left)
        right = extraer_literal_o_plantilla(node.right)
        if left and right:
            kind = "fstring" if "fstring" in (left[0], right[0]) else "const"
            return (kind, left[1] + right[1], left[2] + right[2])
    if isinstance(node, ast.Dict):
        for k, v in zip(node.keys, node.values):
            if isinstance(k, ast.Constant) and k.value in ("message", "mensaje", "detail"):
                sub = extraer_literal_o_plantilla(v)
                if sub:
                    return sub
    return None


def escanear_fuente(codigo: str, ruta_relativa: str) -> list[dict[str, object]]:
    """Escanea un módulo Python y devuelve los detalles castellanos sin traducción EN."""
    tree = ast.parse(codigo)
    hallazgos: list[dict[str, object]] = []

    def _comprobar(nodo_val: ast.AST, linea: int, origen: str) -> None:
        ext = extraer_literal_o_plantilla(nodo_val)
        if not ext:
            return
        kind, norm, sample = ext
        if not parece_espanol(norm):
            return
        traducido = traducir(sample, "en")
        if traducido == sample:
            hallazgos.append(
                {
                    "file": ruta_relativa,
                    "line": linea,
                    "origin": origen,
                    "kind": kind,
                    "text": norm,
                    "fingerprint": f"{ruta_relativa}::{origen}::{norm}",
                }
            )

    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        fname = fn.id if isinstance(fn, ast.Name) else (fn.attr if isinstance(fn, ast.Attribute) else "")
        if fname == "HTTPException":
            det = None
            for kw in node.keywords:
                if kw.arg == "detail":
                    det = kw.value
                    break
            if det is None and len(node.args) >= 2:
                det = node.args[1]
            if det is not None:
                _comprobar(det, node.lineno, "HTTPException")
        elif fname == "require_owned_molecule":
            for kw in node.keywords:
                if kw.arg in ("forbidden_detail", "missing_detail"):
                    _comprobar(kw.value, node.lineno, f"require_owned_molecule.{kw.arg}")
        elif fname == "JSONResponse":
            for kw in node.keywords:
                if kw.arg == "content":
                    _comprobar(kw.value, node.lineno, "JSONResponse")
    return hallazgos


def escanear_repositorio(root: Path = ROOT) -> list[dict[str, object]]:
    hallazgos: list[dict[str, object]] = []
    for path in archivos_objetivo(root):
        rel = path.relative_to(root).as_posix()
        hallazgos.extend(escanear_fuente(path.read_text(encoding="utf-8"), rel))
    return sorted(hallazgos, key=lambda item: (str(item["file"]), int(item["line"]), str(item["text"])))


def evaluar_trinquete(hallazgos: list[dict[str, object]], baseline: dict) -> list[str]:
    """Devuelve lista de errores si subió el conteo o apareció una huella nueva."""
    errores: list[str] = []
    prev_count = int(baseline.get("pendientes", 0))
    known_fps = set(baseline.get("fingerprints", []))
    if len(hallazgos) > prev_count:
        errores.append(
            f"El número de detalles HTTP en castellano sin traducción subió de {prev_count} a {len(hallazgos)}."
        )
    nuevos = [h for h in hallazgos if str(h["fingerprint"]) not in known_fps]
    for item in nuevos:
        errores.append(
            f"Nuevo detalle HTTP sin traducción EN: {item['file']}:{item['line']} "
            f"[{item['origin']}] {item['text']!r}"
        )
    return errores


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="falla si hay pendientes nuevos o sube el conteo")
    mode.add_argument("--report", action="store_true", help="muestra el estado sin fallar")
    mode.add_argument("--write", action="store_true", help="actualiza el archivo baseline JSON")
    args = parser.parse_args()

    hallazgos = escanear_repositorio()
    if args.write:
        payload = {
            "version": 1,
            "pendientes": len(hallazgos),
            "fingerprints": sorted({str(h["fingerprint"]) for h in hallazgos}),
        }
        BASELINE_PATH.parent.mkdir(parents=True, exist_ok=True)
        BASELINE_PATH.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Baseline HTTP i18n escrita: {len(hallazgos)} pendientes en {BASELINE_PATH.relative_to(ROOT)}")
        return 0

    if args.report:
        print(f"Detalles HTTP pendientes de traducción EN: {len(hallazgos)}")
        for item in hallazgos:
            print(f" - {item['file']}:{item['line']} [{item['origin']}] {item['text']!r}")
        return 0

    if not BASELINE_PATH.is_file():
        print(f"Falta baseline {BASELINE_PATH.relative_to(ROOT)}", file=sys.stderr)
        return 1
    baseline = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
    errores = evaluar_trinquete(hallazgos, baseline)
    if errores:
        for err in errores:
            print(err, file=sys.stderr)
        return 1
    print(f"HTTP i18n: {len(hallazgos)} pendientes (baseline <= {baseline.get('pendientes', 0)}) — OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
