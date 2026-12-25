"""Pruebas de nombres reservados Windows en utils.local_storage (sin is_reserved deprecado)."""

from __future__ import annotations

import warnings

import pytest

from utils import local_storage


@pytest.mark.parametrize(
    "bad_name",
    [
        "CON",
        "con",
        "nul.txt",
        "PRN.pdb",
        "aux.sdf",
        "COM1",
        "com9.log",
        "LPT1",
        "lpt9.json",
        "sub/CON/file.txt",
        "sub/nul.txt",
    ],
)
def test_path_for_rechaza_nombres_reservados_windows_sin_warning(bad_name, tmp_path, monkeypatch):
    monkeypatch.setattr(local_storage, "data_dir", lambda: tmp_path)
    with warnings.catch_warnings(record=True) as captured:
        warnings.simplefilter("always", DeprecationWarning)
        with pytest.raises(ValueError, match="inválido"):
            local_storage.path_for(bad_name)
    assert [w for w in captured if issubclass(w.category, DeprecationWarning)] == []


@pytest.mark.parametrize(
    "valid_name",
    [
        "console.txt",
        "nullify/result.json",
        "COM10/data.pdb",
        "LPT0.txt",
        "auxiliary/pose.sdf",
    ],
)
def test_path_for_permite_nombres_normales_parecidos(valid_name, tmp_path, monkeypatch):
    monkeypatch.setattr(local_storage, "data_dir", lambda: tmp_path)
    resolved = local_storage.path_for(valid_name)
    assert resolved.is_relative_to(tmp_path.resolve())
