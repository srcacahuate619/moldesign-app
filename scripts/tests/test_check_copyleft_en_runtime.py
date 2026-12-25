"""Controles de scripts/check_copyleft_en_runtime.py (A13 y cierre del bypass por prosa)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]


def _cargar():
    spec = importlib.util.spec_from_file_location(
        "check_copyleft_en_runtime",
        RAIZ / "scripts" / "check_copyleft_en_runtime.py",
    )
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


def test_mencion_en_prosa_no_autoriza_padelpy_agpl(tmp_path, monkeypatch):
    """Regresión real: THIRD_PARTY_NOTICES.md menciona `padelpy` en un aviso histórico;
    eso NUNCA puede autorizar un paquete AGPL-3.0 dentro de site-packages."""
    mod = _cargar()
    sp = tmp_path / "site-packages"
    lic = sp / "padelpy" / "PaDEL-Descriptor" / "license" / "LICENSE.txt"
    lic.parent.mkdir(parents=True)
    lic.write_text("GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n", encoding="utf-8")

    avisos = tmp_path / "THIRD_PARTY_NOTICES.md"
    avisos.write_text(
        "> puerta existe porque el runtime llevaba `padelpy`, que arrastraba AGPL-3.0.\n"
        "## La tipografía DarkGarden que ReportLab empaqueta\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(mod, "AVISOS", avisos)
    monkeypatch.setattr(sys, "argv", ["check_copyleft_en_runtime.py", "--runtime", str(sp)])
    assert mod.main() == 1


def test_reportlab_declarado_pasa_y_sin_runtime_falla_en_cerrado(tmp_path, monkeypatch):
    mod = _cargar()
    sp = tmp_path / "site-packages"
    lic = sp / "reportlab" / "fonts" / "DarkGarden-copying.txt"
    lic.parent.mkdir(parents=True)
    lic.write_text("GNU GENERAL PUBLIC LICENSE\nVersion 2\n", encoding="utf-8")

    avisos = tmp_path / "THIRD_PARTY_NOTICES.md"
    avisos.write_text("## La tipografía DarkGarden que ReportLab empaqueta\n", encoding="utf-8")
    monkeypatch.setattr(mod, "AVISOS", avisos)

    monkeypatch.setattr(sys, "argv", ["check_copyleft_en_runtime.py", "--runtime", str(sp)])
    assert mod.main() == 0

    ausente = tmp_path / "no-existe"
    monkeypatch.setattr(sys, "argv", ["check_copyleft_en_runtime.py", "--runtime", str(ausente)])
    assert mod.main() == 1

    monkeypatch.setattr(
        sys, "argv", ["check_copyleft_en_runtime.py", "--runtime", str(ausente), "--permitir-ausente"]
    )
    assert mod.main() == 0


def test_verify_desktop_bundle_corre_copyleft_sobre_bundle_real(tmp_path):
    """Revisión 2026-12-24, hallazgo medio #6: el verificador del bundle ejecuta
    check_copyleft_en_runtime SIN --permitir-ausente sobre el site-packages staged."""
    spec = importlib.util.spec_from_file_location(
        "verify_desktop_bundle",
        RAIZ / "scripts" / "verify_desktop_bundle.py",
    )
    vdb = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(vdb)

    from rutas_plataforma import site_packages_de

    resources = tmp_path / "resources"
    sp = site_packages_de(resources / "python")
    sp.mkdir(parents=True)
    # Paquete MIT inocuo: pasa incluso invocando con root relativo (como npm run verify:desktop-runtime desde frontend/).
    mit_lic = sp / "okpkg" / "LICENSE"
    mit_lic.parent.mkdir(parents=True)
    mit_lic.write_text("MIT License\nPermission is hereby granted...\n", encoding="utf-8")
    import os

    prev_cwd = Path.cwd()
    try:
        os.chdir(RAIZ / "frontend")
        vdb.validate_copyleft_runtime(Path(".."), resources)
    finally:
        os.chdir(prev_cwd)

    # Plantar padelpy AGPL-3.0 dentro del bundle staged: DEBE bloquear el build.
    agpl_lic = sp / "padelpy" / "PaDEL-Descriptor" / "license" / "LICENSE.txt"
    agpl_lic.parent.mkdir(parents=True)
    agpl_lic.write_text("GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n", encoding="utf-8")
    import pytest

    with pytest.raises(RuntimeError):
        vdb.validate_copyleft_runtime(RAIZ, resources)
