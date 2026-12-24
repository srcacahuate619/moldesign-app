"""Proyección paginable del historial: snapshots por corrida y filas heredadas."""
from sqlalchemy import and_, case, exists, literal, or_, select, union_all
from sqlalchemy.orm import aliased
from core.models import EvaluationResultORM, EvaluationRunORM, MoleculeORM, TargetORM

NUMERIC_FIELDS = (
    'total_score', 'affinity_kcal', 'affinity_score', 'adme_score', 'druglikeness_score',
    'molecular_weight', 'log_p', 'tpsa', 'qed', 'sa_score', 'gnn_score',
)
BOOLEAN_FIELDS = ('lipinski_pass', 'is_pains')
STRING_FIELDS = ('blockchain_tx_id', 'evaluated_at', 'weights_calibration_id', 'target_family')

def history_rows(user_id, *, columnas=None):
    """La proyección actual sólo entra si su task_id aún no tiene snapshot.

    Los campos científicos de una corrida provienen exclusivamente de su JSON.
    Molécula y target aportan identidad y etiquetas; nunca cifras de otra corrida.
    Las filas sin task_id anteriores a snapshots se conservan sin inventar un ID.

    ``columnas`` permite pedir sólo un subconjunto de columnas. El ``COUNT(*)``
    del historial lo usa para no evaluar las extracciones JSON de campos que
    ningún filtro consulta; con ``None`` (defecto) se conserva la proyección
    completa de siempre.
    """
    seleccion = None if columnas is None else set(columnas)

    snap = EvaluationRunORM.snapshot_json
    archive = EvaluationRunORM.task_id.like('projection-archive:%')
    recorded_task = snap['task_id'].as_string()
    other_run = aliased(EvaluationRunORM)
    already_preserved = exists(select(other_run.id).where(
        other_run.molecule_id == EvaluationRunORM.molecule_id,
        other_run.task_id == recorded_task,
        other_run.id != EvaluationRunORM.id,
    )).correlate(EvaluationRunORM)
    canonical_task = case((and_(archive, recorded_task.isnot(None)), recorded_task),
                          else_=EvaluationRunORM.task_id)
    matching = exists(select(EvaluationRunORM.id).where(
        EvaluationRunORM.molecule_id == MoleculeORM.id,
        or_(EvaluationRunORM.task_id == EvaluationResultORM.task_id,
            and_(archive, recorded_task == EvaluationResultORM.task_id)),
    )).correlate(MoleculeORM, EvaluationResultORM)
    any_run = exists(select(EvaluationRunORM.id).where(
        EvaluationRunORM.molecule_id == MoleculeORM.id,
    )).correlate(MoleculeORM)
    # `is_saved` es de la corrida. Una fila heredada sin snapshot sólo se marca
    # cuando la molécula se guardó por la vía anterior y ninguna ficha propia
    # de corrida la sustituyó.
    any_saved_run = exists(select(EvaluationRunORM.id).where(
        EvaluationRunORM.molecule_id == MoleculeORM.id,
        EvaluationRunORM.saved_at.isnot(None),
    )).correlate(MoleculeORM)

    frozen_campos = [
        ('molecule_id', MoleculeORM.id.label('molecule_id')),
        ('smiles', MoleculeORM.smiles),
        ('name', MoleculeORM.name),
        ('target_pdb_id', TargetORM.pdb_id.label('target_pdb_id')),
        ('target_id', MoleculeORM.target_id),
        ('is_saved', EvaluationRunORM.saved_at.isnot(None).label('is_saved')),
        ('run_id', EvaluationRunORM.id.label('run_id')),
        ('task_id', canonical_task.label('task_id')),
        ('status', case(
            (EvaluationRunORM.status == 'SUCCESS', 'evaluated'),
            (EvaluationRunORM.status == 'FAILURE', 'failed'),
            else_=EvaluationRunORM.status,
        ).label('status')),
        ('created_at', EvaluationRunORM.created_at),
        *[(key, snap[key].as_float().label(key)) for key in NUMERIC_FIELDS],
        *[(key, snap[key].as_boolean().label(key)) for key in BOOLEAN_FIELDS],
        *[(key, snap[key].as_string().label(key)) for key in STRING_FIELDS],
        ('docking_protocol', snap['docking_protocol'].as_json().label('docking_protocol')),
    ]
    legacy_campos = [
        ('molecule_id', MoleculeORM.id.label('molecule_id')),
        ('smiles', MoleculeORM.smiles),
        ('name', MoleculeORM.name),
        ('target_pdb_id', TargetORM.pdb_id.label('target_pdb_id')),
        ('target_id', MoleculeORM.target_id),
        ('is_saved', and_(
            MoleculeORM.is_saved.is_(True), ~any_saved_run,
        ).label('is_saved')),
        ('run_id', literal(None).label('run_id')),
        ('task_id', EvaluationResultORM.task_id),
        ('status', MoleculeORM.status.label('status')),
        ('created_at', MoleculeORM.created_at),
        *[(key, getattr(EvaluationResultORM, key)) for key in NUMERIC_FIELDS],
        *[(key, getattr(EvaluationResultORM, key)) for key in BOOLEAN_FIELDS],
        *[(key, getattr(EvaluationResultORM, key)) for key in STRING_FIELDS],
        ('docking_protocol', EvaluationResultORM.docking_protocol),
    ]

    def _elegidas(campos):
        elegidas = [
            expresion for nombre, expresion in campos
            if seleccion is None or nombre in seleccion
        ]
        if not elegidas:
            # `SELECT` sin columnas no existe; el literal conserva una fila por
            # entrada del UNION ALL sin evaluar ninguna proyección JSON.
            elegidas = [literal(1).label('_fila')]
        return elegidas

    frozen = select(*_elegidas(frozen_campos)).select_from(EvaluationRunORM).join(
        MoleculeORM, EvaluationRunORM.molecule_id == MoleculeORM.id
    ).join(TargetORM, MoleculeORM.target_id == TargetORM.id).where(
        MoleculeORM.user_id == user_id,
        or_(~archive, recorded_task.is_(None), ~already_preserved),
    )
    legacy = select(*_elegidas(legacy_campos)).select_from(MoleculeORM).join(
        TargetORM, MoleculeORM.target_id == TargetORM.id
    ).outerjoin(
        EvaluationResultORM, EvaluationResultORM.molecule_id == MoleculeORM.id
    ).where(MoleculeORM.user_id == user_id, or_(
        and_(EvaluationResultORM.task_id.isnot(None), ~matching), ~any_run,
    ))
    return union_all(frozen, legacy).subquery('history_rows')


async def blockchain_tx_ids_for_runs(db, run_ids):
    """Resuelve el sello de las corridas de una página sin cargar su snapshot.

    La lista del historial sólo necesita ``blockchain_tx_id``. El snapshot
    congelado puede ser grande; el sello posterior vive como addendum de tipo
    ``certificate``. Se aplican en el mismo orden que
    ``Repository.materialize_run_snapshot`` y se verifica su hash, de modo que
    un addendum corrupto sigue siendo un error explícito. Devuelve sólo las
    corridas cuyo certificado tiene el campo: las demás conservan el valor del
    snapshot que ya proyecta ``history_rows``.
    """
    import hashlib
    import json

    from core.models import EvaluationRunAddendumORM

    if not run_ids:
        return {}
    corridas = (await db.execute(
        select(
            EvaluationRunORM.id,
            EvaluationRunORM.molecule_id,
            EvaluationRunORM.task_id,
        ).where(EvaluationRunORM.id.in_(list(run_ids)))
    )).all()
    if not corridas:
        return {}

    task_ids = list({task_id for _, _, task_id in corridas})
    addendas = (await db.execute(
        select(
            EvaluationRunAddendumORM.id,
            EvaluationRunAddendumORM.molecule_id,
            EvaluationRunAddendumORM.task_id,
            EvaluationRunAddendumORM.payload_json,
            EvaluationRunAddendumORM.sha256,
        )
        .where(
            EvaluationRunAddendumORM.kind == 'certificate',
            EvaluationRunAddendumORM.task_id.in_(task_ids),
        )
        .order_by(EvaluationRunAddendumORM.created_at, EvaluationRunAddendumORM.id)
    )).all()
    por_corrida = {}
    for aid, molecule_id, task_id, payload, sha256 in addendas:
        por_corrida.setdefault((molecule_id, task_id), []).append(
            (aid, payload, sha256)
        )

    resultado = {}
    for run_id, molecule_id, task_id in corridas:
        for aid, payload, sha256 in por_corrida.get((molecule_id, task_id), ()):
            encoded = json.dumps(
                payload, sort_keys=True, ensure_ascii=False,
                separators=(',', ':'), allow_nan=False,
            ).encode('utf-8')
            if hashlib.sha256(encoded).hexdigest() != sha256:
                raise ValueError(f'Addendum corrupto: {aid}')
            if isinstance(payload, dict) and 'blockchain_tx_id' in payload:
                resultado[run_id] = payload.get('blockchain_tx_id')
    return resultado

def render_history_receipt(molecule, snapshot):
    """Renderiza el recibo conservado; no consulta el resultado mutable actual."""
    from datetime import datetime
    from uuid import UUID
    from hashlib import sha256
    from sqlalchemy import DateTime, Uuid
    from services.blockchain.pdf_generator import generate_certificate_pdf
    from utils.local_storage import path_for

    values = {}
    for column in EvaluationResultORM.__table__.columns:
        value = snapshot.get(column.name)
        if value is not None and isinstance(column.type, DateTime):
            value = datetime.fromisoformat(value)
        elif value is not None and isinstance(column.type, Uuid):
            value = UUID(value)
        values[column.name] = value
    evaluation = EvaluationResultORM(**values)
    poses = None
    expected = ((snapshot.get('docking_protocol') or {}).get('execution_provenance') or {}).get('poses_sha256')
    if expected and snapshot.get('poses_file_path'):
        try:
            raw = path_for(snapshot['poses_file_path']).read_bytes()
            if sha256(raw).hexdigest() == expected:
                poses = raw.decode('utf-8')
        except (OSError, ValueError, UnicodeError):
            pass  # ausencia visible; nunca sustituir por las poses de otra ejecución
    return generate_certificate_pdf(molecule, evaluation, molecule.target.name,
                                    pose_sdf_content=poses, receptor_pdb_content=None).getvalue()
