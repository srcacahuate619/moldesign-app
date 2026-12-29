"""El trabajo hecho como invitado se puede llevar a una cuenta registrada.

`Desktop User` existe para que se pueda evaluar sin registrarse, y funciona:
tiene `user_id`, sus corridas se persisten y se recuperan. El problema es lo que
pasa después. Un investigador prueba el producto, evalúa diez moléculas, decide
que le sirve, se registra… y su trabajo se queda en la cuenta invitada, donde no
puede certificarlo ni asociarlo a su identidad.

Hasta ahora la única salida era seguir usando el invitado, que es exactamente lo
contrario de «identidad aislada»: convertía la cuenta invitada en el espacio
compartido de la máquina.

Reglas que fijan estas pruebas:

* **selectivo**: se traspasa lo que el investigador elige, no todo por defecto.
  Su trabajo es suyo, incluida la decisión de dejar algo atrás;
* **transaccional**: o se mueve todo lo pedido o no se mueve nada. Un traspaso a
  medias deja moléculas cuyo resultado apunta a otra cuenta;
* **idempotente**: repetirlo no duplica ni falla. Un clic doble, una reconexión
  o un reintento del cliente no pueden romperlo;
* **en un solo sentido**: del invitado a una cuenta registrada. Nadie puede
  tomar de una cuenta registrada, ni el invitado tomar de nadie.
"""

from __future__ import annotations

import uuid

import pytest
from fastapi import HTTPException

from services.accounts.traspaso import (
    TraspasoNoPermitido,
    planificar_traspaso,
)

INVITADO = uuid.uuid4()
ALICE = uuid.uuid4()
BOB = uuid.uuid4()


class _Fila:
    def __init__(self, id_, user_id):
        self.id = id_
        self.user_id = user_id


class TestQuePuedeTraspasarse:
    def test_lo_del_invitado_se_traspasa(self):
        molecula = _Fila(uuid.uuid4(), INVITADO)

        plan = planificar_traspaso(
            filas=[molecula], destino=ALICE, invitado=INVITADO, solicitadas=[molecula.id]
        )

        assert plan.a_mover == [molecula.id]
        assert plan.ya_estaban == []

    def test_lo_que_ya_es_del_destino_no_es_un_error(self):
        """Idempotencia: repetir el traspaso no puede fallar."""
        molecula = _Fila(uuid.uuid4(), ALICE)

        plan = planificar_traspaso(
            filas=[molecula], destino=ALICE, invitado=INVITADO, solicitadas=[molecula.id]
        )

        assert plan.a_mover == []
        assert plan.ya_estaban == [molecula.id]

    def test_lo_de_otra_cuenta_no_se_toca_y_se_rechaza_entero(self):
        de_bob = _Fila(uuid.uuid4(), BOB)
        del_invitado = _Fila(uuid.uuid4(), INVITADO)

        with pytest.raises(TraspasoNoPermitido) as error:
            planificar_traspaso(
                filas=[de_bob, del_invitado],
                destino=ALICE,
                invitado=INVITADO,
                solicitadas=[de_bob.id, del_invitado.id],
            )

        assert str(de_bob.id) in str(error.value)

    def test_lo_que_no_existe_se_rechaza_entero(self):
        """Transaccional: si algo de lo pedido no está, no se mueve nada."""
        del_invitado = _Fila(uuid.uuid4(), INVITADO)
        fantasma = uuid.uuid4()

        with pytest.raises(TraspasoNoPermitido) as error:
            planificar_traspaso(
                filas=[del_invitado],
                destino=ALICE,
                invitado=INVITADO,
                solicitadas=[del_invitado.id, fantasma],
            )

        assert str(fantasma) in str(error.value)


class TestElSentidoDelTraspaso:
    def test_el_invitado_no_puede_recibir(self):
        molecula = _Fila(uuid.uuid4(), ALICE)

        with pytest.raises(TraspasoNoPermitido):
            planificar_traspaso(
                filas=[molecula],
                destino=INVITADO,
                invitado=INVITADO,
                solicitadas=[molecula.id],
            )

    def test_una_cuenta_no_puede_tomar_de_otra_cuenta(self):
        molecula = _Fila(uuid.uuid4(), BOB)

        with pytest.raises(TraspasoNoPermitido):
            planificar_traspaso(
                filas=[molecula], destino=ALICE, invitado=INVITADO, solicitadas=[molecula.id]
            )


class TestLaSeleccion:
    def test_nada_se_mueve_si_no_se_pide(self):
        """Por defecto no se traspasa: es una decisión del investigador."""
        molecula = _Fila(uuid.uuid4(), INVITADO)

        plan = planificar_traspaso(
            filas=[molecula], destino=ALICE, invitado=INVITADO, solicitadas=[]
        )

        assert plan.a_mover == []
        assert plan.esta_vacio is True

    def test_se_mueve_solo_lo_elegido(self):
        una = _Fila(uuid.uuid4(), INVITADO)
        otra = _Fila(uuid.uuid4(), INVITADO)

        plan = planificar_traspaso(
            filas=[una, otra], destino=ALICE, invitado=INVITADO, solicitadas=[una.id]
        )

        assert plan.a_mover == [una.id]


class TestElEndpoint:
    @pytest.mark.asyncio
    async def test_la_cuenta_invitada_no_puede_pedir_un_traspaso(self):
        from types import SimpleNamespace

        from api.routers.auth import traspasar_del_invitado
        from core.identity import GUEST_EMAIL
        from core.models import TraspasoRequest

        invitado = SimpleNamespace(id=INVITADO, email=GUEST_EMAIL)

        with pytest.raises(HTTPException) as error:
            await traspasar_del_invitado(
                data=TraspasoRequest(molecule_ids=[], cohort_ids=[]),
                current_user=invitado,
                db=None,
            )

        assert error.value.status_code == 403

    @pytest.mark.asyncio
    async def test_un_traspaso_vacio_no_toca_la_base(self):
        from types import SimpleNamespace

        from api.routers.auth import traspasar_del_invitado
        from core.models import TraspasoRequest

        class _DbQueDelata:
            async def execute(self, *_a, **_kw):  # pragma: no cover
                raise AssertionError("un traspaso vacío no tiene nada que consultar")

        respuesta = await traspasar_del_invitado(
            data=TraspasoRequest(molecule_ids=[], cohort_ids=[]),
            current_user=SimpleNamespace(id=ALICE, email="alice@x.com"),
            db=_DbQueDelata(),
        )

        assert respuesta.moleculas_traspasadas == 0
        assert respuesta.cohortes_traspasadas == 0

    @pytest.mark.asyncio
    async def test_desktop_login_exige_secreto_salvo_bandera_qa_explicita(self, monkeypatch, tmp_path):
        from fastapi import FastAPI
        from httpx import ASGITransport, AsyncClient
        from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
        from api import auth as api_auth
        from api.routers.auth import router as auth_router
        from core.database import get_db
        from core.models import Base

        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'guest_qa.sqlite'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async def db_override():
            async with factory() as session:
                yield session
                await session.commit()

        app = FastAPI()
        app.include_router(auth_router)
        app.dependency_overrides[get_db] = db_override

        monkeypatch.delenv("MOLDESIGN_ALLOW_BROWSER_GUEST", raising=False)
        monkeypatch.setenv("MOLDESIGN_LAUNCH_TOKEN", "x" * 40)
        try:
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as client:
                assert (await client.get("/auth/desktop-login")).status_code == 403

                monkeypatch.setenv("MOLDESIGN_ALLOW_BROWSER_GUEST", "1")
                monkeypatch.delenv("MOLDESIGN_LAUNCH_TOKEN", raising=False)
                api_auth._BROWSER_GUEST_SECRET = None
                ok = await client.get("/auth/desktop-login")
                assert ok.status_code == 200, ok.text
                body = ok.json()
                assert body["is_guest"] is True
                assert body["access_token"]
        finally:
            await engine.dispose()

    @pytest.mark.asyncio
    async def test_traspaso_transfiere_tambien_task_owner_y_evaluation_request(self, monkeypatch, tmp_path):
        from fastapi import FastAPI
        from httpx import ASGITransport, AsyncClient
        from sqlalchemy import select
        from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
        from api import auth as api_auth
        from api.routers.auth import router as auth_router
        from core.database import get_db
        from core.models import Base, EvaluationRequestORM, EvaluationRunORM, MoleculeORM, TargetORM
        from utils.cache import cache

        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'traspaso_task.sqlite'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)

        async def db_override():
            async with factory() as session:
                yield session
                await session.commit()

        app = FastAPI()
        app.include_router(auth_router)
        app.dependency_overrides[get_db] = db_override

        monkeypatch.setenv("MOLDESIGN_ALLOW_BROWSER_GUEST", "1")
        monkeypatch.delenv("MOLDESIGN_LAUNCH_TOKEN", raising=False)
        api_auth._BROWSER_GUEST_SECRET = None

        try:
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as client:
                guest = (await client.get("/auth/desktop-login")).json()
                guest_uid = uuid.UUID(guest["user_id"])

                reg = await client.post("/auth/register", json={
                    "email": f"nuevo_{uuid.uuid4().hex[:8]}@example.org",
                    "username": f"nuevo_{uuid.uuid4().hex[:8]}",
                    "password": "ClaveSegura123!",
                })
                assert reg.status_code == 201, reg.text
                cuenta = reg.json()
                nuevo_uid = uuid.UUID(cuenta["user_id"])

                target_id = uuid.uuid4()
                mol_id = uuid.uuid4()
                task_id = f"task-traspaso-{uuid.uuid4().hex[:8]}"
                async with factory() as db:
                    db.add(TargetORM(
                        id=target_id, pdb_id="8T69", name="VMAT2", chain="A",
                        grid_center_x=0.0, grid_center_y=0.0, grid_center_z=0.0,
                    ))
                    db.add(MoleculeORM(
                        id=mol_id, user_id=guest_uid, target_id=target_id,
                        smiles="CCO", smiles_hash="a" * 64, name="Etanol Invitado", status="evaluated",
                    ))
                    db.add(EvaluationRequestORM(
                        task_id=task_id, owner_id=str(guest_uid), configuration_json={"smiles": "CCO"}, status="SUCCESS",
                    ))
                    db.add(EvaluationRunORM(
                        task_id=task_id, molecule_id=mol_id,
                        snapshot_json={"affinity_kcal": -6.5}, status="SUCCESS",
                    ))
                    await db.commit()
                await cache.set(f"task_owner:{task_id}", str(guest_uid), ttl=3600)

                res = await client.post(
                    "/auth/traspaso",
                    headers={"Authorization": f"Bearer {cuenta['access_token']}"},
                    json={"molecule_ids": [str(mol_id)], "cohort_ids": [], "guest_token": guest["access_token"]},
                )
                assert res.status_code == 200, res.text
                assert res.json()["moleculas_traspasadas"] == 1

                # Verificar que la caché y EvaluationRequestORM ahora pertenecen al dueño nuevo (no 403 en /evaluation/status).
                assert await cache.get(f"task_owner:{task_id}") == str(nuevo_uid)
                async with factory() as db:
                    req_row = (await db.execute(select(EvaluationRequestORM).where(EvaluationRequestORM.task_id == task_id))).scalar_one()
                    assert req_row.owner_id == str(nuevo_uid)
                    mol_row = (await db.execute(select(MoleculeORM).where(MoleculeORM.id == mol_id))).scalar_one()
                    assert mol_row.user_id == nuevo_uid
        finally:
            await engine.dispose()
