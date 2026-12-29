"""Pruebas de soporte Linux para Molcy (corredor Unix, autodetección, MN propio, tar.xz) y MolChat local (.gguf)."""
from __future__ import annotations

import io
import json
import stat
import sys
import tarfile
from pathlib import Path

import pytest

from services.molcy import autodeteccion as ad
from services.molcy import correr_caso_unix, installation, python_auxiliar as pa
from services.molchat_host import modelos_locales
from services import provider_config_store as pcs


def _mk_exec(path: Path, content: bytes = b"#!/bin/sh\n") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def _mk_mn(ext_dir: Path, version: str = "520.3.0") -> Path:
    manifest = ext_dir / "blender_org" / "molecularnodes" / "blender_manifest.toml"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(f'version = "{version}"\n', encoding="utf-8")
    return ext_dir


def test_python_auxiliar_linux_devuelve_interprete_directo():
    if sys.platform == "win32":
        pytest.skip("sólo Linux/Unix")
    ruta = pa.python_auxiliar()
    assert ruta == Path(sys.executable)
    assert ruta.is_file()


def test_autodeteccion_linux_encuentra_blender_y_molecular_nodes(tmp_path):
    if sys.platform == "win32":
        pytest.skip("sólo Linux/Unix")
    home = tmp_path / "home"
    proyecto = home / "proyectos" / "molcy-igpu-01"
    blender = _mk_exec(proyecto / "blender" / "blender")
    (proyecto / "blender" / "5.2").mkdir(parents=True)
    ext = _mk_mn(proyecto / "perfil" / "extensions", "520.3.0")

    ent = ad.Entorno(env={"HOME": str(home), "PATH": ""})
    encontrados = ad.buscar(ent)
    assert any(c.ruta == blender and c.version == (5, 2) for c in encontrados)

    mn = ad.buscar_molecular_nodes(blender, home=home)
    assert any(item["ruta"] == str(ext.resolve()) and item["version"] == "520.3.0" for item in mn)


def test_normalizar_extensions_dir_acepta_cuatro_niveles(tmp_path):
    perfil = tmp_path / "perfil"
    ext = _mk_mn(perfil / "extensions", "520.3.0")
    assert installation.normalizar_extensions_dir(str(ext)) == ext.resolve()
    assert installation.normalizar_extensions_dir(str(ext / "blender_org")) == ext.resolve()
    assert installation.normalizar_extensions_dir(str(ext / "blender_org" / "molecularnodes")) == ext.resolve()
    assert installation.normalizar_extensions_dir(str(perfil)) == ext.resolve()

    vacia = tmp_path / "vacia"
    vacia.mkdir()
    with pytest.raises(ValueError, match="Molecular Nodes"):
        installation.normalizar_extensions_dir(str(vacia))


def test_environment_expone_blender_user_extensions_para_blender_existente(tmp_path, monkeypatch):
    datos = tmp_path / "data"
    datos.mkdir()
    monkeypatch.setattr(installation, "data_dir", lambda: datos)
    blender = _mk_exec(tmp_path / "mi-blender" / installation.EXECUTABLE_NAME)
    ext = _mk_mn(tmp_path / "mi-perfil" / "extensions", "520.3.0")
    installation.configure("existente", str(blender), None, str(ext))
    env = installation.environment(blender)
    assert env["BLENDER_USER_EXTENSIONS"] == str(ext.resolve())


def _crear_tar_xz(path: Path, entries: list[tuple[str, str, bytes | str]]) -> Path:
    with tarfile.open(path, "w:xz") as tf:
        for name, kind, payload in entries:
            info = tarfile.TarInfo(name=name)
            if kind == "file":
                data = payload if isinstance(payload, bytes) else payload.encode()
                info.size = len(data)
                info.mode = 0o755
                tf.addfile(info, io.BytesIO(data))
            elif kind == "sym":
                info.type = tarfile.SYMTYPE
                info.linkname = str(payload)
                tf.addfile(info)
    return path


def test_validate_tar_permite_symlink_interno_y_rechaza_escape(tmp_path, monkeypatch):
    monkeypatch.setattr(installation, "ARCHIVE_ROOT", "blender-5.2.2-linux-x64")
    monkeypatch.setattr(installation, "EXECUTABLE_NAME", "blender")
    bueno = _crear_tar_xz(
        tmp_path / "bueno.tar.xz",
        [
            ("blender-5.2.2-linux-x64/blender", "file", b"bin"),
            ("blender-5.2.2-linux-x64/lib/liba.so.1", "file", b"so"),
            ("blender-5.2.2-linux-x64/lib/liba.so", "sym", "liba.so.1"),
        ],
    )
    installation._validate_tar(bueno)

    malo = _crear_tar_xz(
        tmp_path / "malo.tar.xz",
        [
            ("blender-5.2.2-linux-x64/blender", "file", b"bin"),
            ("blender-5.2.2-linux-x64/lib/evil", "sym", "../../../etc/passwd"),
        ],
    )
    with pytest.raises(ValueError, match="enlace"):
        installation._validate_tar(malo)


def test_correr_caso_unix_falla_limpio_sin_blender(tmp_path):
    rc = correr_caso_unix.main([
        "--pdb", "2X90",
        "--sufijo", "abc123",
        "--carpeta", str(tmp_path / "salida"),
        "--blender", str(tmp_path / "no-existe"),
        "--root", str(tmp_path / "engine"),
    ])
    assert rc == 1
    fallo = (tmp_path / "salida" / "FALLO_biblioteca_abc123.txt").read_text(encoding="utf-8")
    assert "SIN_BLENDER" in fallo


def test_modelos_locales_descubre_gguf_y_valida_extension(tmp_path, monkeypatch):
    carpeta = tmp_path / "descargas"
    carpeta.mkdir()
    gguf = carpeta / "qwen-test.gguf"
    gguf.write_bytes(b"GGUF-datos")
    no_gguf = carpeta / "notas.txt"
    no_gguf.write_text("hola", encoding="utf-8")
    vacio = carpeta / "vacio.gguf"
    vacio.write_bytes(b"")

    encontrados = modelos_locales.buscar_modelos_gguf(extra_roots=[carpeta])
    rutas = [m["ruta"] for m in encontrados]
    assert str(gguf.resolve()) in rutas
    assert str(vacio.resolve()) not in rutas
    assert str(no_gguf.resolve()) not in rutas

    with pytest.raises(ValueError, match="\\.gguf"):
        modelos_locales._validar_gguf(str(no_gguf))

    store = tmp_path / "store"
    store.mkdir()
    monkeypatch.setattr(pcs, "_STORE_DIR", store)
    monkeypatch.setattr(pcs, "_STORE_FILE", store / "provider_config.json")
    monkeypatch.setattr(pcs, "_SECRET_KEY_FILE", store / "secret_key")
    (store / "secret_key").write_text("00" * 32, encoding="utf-8")
    monkeypatch.setattr(pcs, "_fernet_cache", None)
    monkeypatch.setattr(modelos_locales, "_llama_binario_disponible", lambda: True)
    monkeypatch.setattr(modelos_locales, "_servidor_local_vivo", lambda *a, **k: False)
    estado = modelos_locales.estado_local("user-1", escanear=False)
    assert estado["llama_server"]["binario_disponible"] is True
    assert estado["llama_server"]["ejecutando"] is False
    assert estado["llama_server"]["habilitado"] is True
    assert estado["ollama"]["habilitado"] is True


def test_apagar_proveedor_local_detiene_llama_y_evita_sondas(tmp_path, monkeypatch):
    import json
    import secrets
    from services import provider_config_store as pcs
    from services.molchat_host import launcher, modelos_locales, proveedores

    store = tmp_path / "store"
    store.mkdir()
    (store / "secret_key").write_text(secrets.token_hex(32), encoding="utf-8")
    monkeypatch.setattr(pcs, "_STORE_DIR", store)
    monkeypatch.setattr(pcs, "_STORE_FILE", store / "provider_config.json")
    monkeypatch.setattr(pcs, "_SECRET_KEY_FILE", store / "secret_key")
    monkeypatch.setattr(pcs, "_fernet_cache", None)

    copia = tmp_path / "molchat"
    cat = copia / proveedores.CATALOGO_RELATIVO
    cat.parent.mkdir(parents=True)
    cat.write_text(
        json.dumps(
            {
                "schema": "moldesign.molchat-catalogo/1",
                "proveedores": [
                    {
                        "id": "openai",
                        "nombre": "OpenAI",
                        "familia": "openai_chat",
                        "base_url": "https://api.openai.com/v1",
                        "remoto": True,
                        "requiere_clave": True,
                        "modelo_por_defecto": "gpt-4.1-mini",
                        "modelos_ejemplo": [],
                        "que_sale": "Chat",
                    },
                    {
                        "id": "llama-server",
                        "nombre": "llama-server",
                        "familia": "llama_server",
                        "base_url": "http://127.0.0.1:8400/v1",
                        "remoto": False,
                        "requiere_clave": False,
                        "modelo_por_defecto": "",
                        "modelos_ejemplo": [],
                        "que_sale": "Nada",
                    },
                    {
                        "id": "ollama",
                        "nombre": "Ollama",
                        "familia": "ollama",
                        "base_url": "http://127.0.0.1:11434",
                        "remoto": False,
                        "requiere_clave": False,
                        "modelo_por_defecto": "",
                        "modelos_ejemplo": [],
                        "que_sale": "Nada",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(launcher, "localizar", lambda: (copia, "ok"))

    class FakeLlama:
        def __init__(self):
            self.is_loaded = True
            self._model_path = "/tmp/demo.gguf"
            self.unloaded = 0

        def unload(self):
            self.is_loaded = False
            self.unloaded += 1

    fake = FakeLlama()
    monkeypatch.setattr(modelos_locales, "_instancia_llama", fake)
    monkeypatch.setattr(modelos_locales, "_cache_gguf", [])
    sondas: list[str] = []
    monkeypatch.setattr(
        modelos_locales,
        "_servidor_local_vivo",
        lambda url, timeout_s=1.0: (sondas.append(url) or False),
    )

    user_id = "user-power"
    pcs.save_active_provider("llama-server", user_id)

    # Apagar llama-server descarga la instancia, limpia activo y no sondea el puerto 8400.
    estado_apagado = modelos_locales.configurar_habilitado_local(user_id, "llama-server", False)
    assert fake.unloaded == 1
    assert estado_apagado["llama_server"]["habilitado"] is False
    assert estado_apagado["llama_server"]["ejecutando"] is False
    assert pcs.load_active_provider(user_id) is None
    assert not any(":8400" in u for u in sondas)

    # Apagar Ollama evita sondas al puerto 11434.
    sondas.clear()
    estado_sin_locales = modelos_locales.configurar_habilitado_local(user_id, "ollama", False)
    assert estado_sin_locales["ollama"]["habilitado"] is False
    assert sondas == []

    # Sincronizar todos salta los locales apagados y no los consulta.
    proveedores.guardar_y_autorizar(
        user_id, "openai", "sk-prueba-0123456789abcdef7890", "api.openai.com"
    )
    consultados: list[str] = []
    proveedores.sincronizar_modelos_todos(
        user_id, fetcher=lambda e, _k: (consultados.append(e["id"]) or ["gpt-4.1-mini"], None)
    )
    assert consultados == ["openai"]

    # Intentar activar o pedir credencial de un proveedor local apagado devuelve 409 proveedor_apagado.
    with pytest.raises(proveedores.ProveedorError) as exc_act:
        proveedores.elegir_activo(user_id, "llama-server")
    assert exc_act.value.estado == 409 and exc_act.value.detalle == {"motivo": "proveedor_apagado"}
    with pytest.raises(proveedores.ProveedorError) as exc_cred:
        proveedores.credencial(user_id, "llama-server", "127.0.0.1")
    assert exc_cred.value.estado == 409 and exc_cred.value.detalle == {"motivo": "proveedor_apagado"}

    # Al volver a encender llama-server y cambiar a OpenAI, elegir_activo detiene llama-server gestionado.
    modelos_locales.configurar_habilitado_local(user_id, "llama-server", True)
    fake2 = FakeLlama()
    monkeypatch.setattr(modelos_locales, "_instancia_llama", fake2)
    proveedores.elegir_activo(user_id, "openai")
    assert fake2.unloaded == 1
    assert modelos_locales._instancia_llama is None
