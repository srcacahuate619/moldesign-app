"""Limitaciones del motor MM-GBSA legacy.

La auditoría reproducible de backend/audits/mmgbsa_parameter_integrity.py
confirma términos angulares ausentes y cargas inconsistentes entre Nonbonded,
GB y excepciones 1-4. No se ha demostrado cancelación de esos errores entre
poses. La resta de tres energías no valida por sí misma el modelo físico.
El reemplazo científico está autorizado, pero aún debe superar sus controles.
"""

from __future__ import annotations

#: Elementos con tipo de átomo asignable en la biblioteca de proteína AMBER14.
#: El fósforo (P) NO tiene tipo de átomo en la biblioteca de proteína y antes
#: caía silenciosamente en ``protein-CT`` (carbono alifático); queda excluido.
ELEMENTOS_PARAMETRIZABLES: frozenset[str] = frozenset({"C", "H", "O", "N", "S"})

#: La condición bajo la cual el número significa algo. Viaja con el número:
#: a la pantalla, a la respuesta del endpoint y al dossier.
MMGBSA_CONDICION: str = (
    "Resultado del motor MM-GBSA legacy invalidado científicamente: el tipado "
    "del ligando sobre AMBER14 presenta parámetros incompletos y cargas "
    "inconsistentes entre electrostática y solvatación. No se ha demostrado "
    "que permita ordenar poses, ni que sus errores se cancelen. No es comparable "
    "entre ligandos distintos ni con un ΔG experimental; no debe sustentar "
    "decisiones científicas hasta validar el protocolo de reemplazo."
)


MMGBSA_NO_DISPONIBLE: str = (
    "MM-GBSA no disponible (MMGBSA_CONDICION): el motor legacy no supera la guardia de "
    "parametrización; las cargas electrostáticas y GB del ligando son inconsistentes. "
    "Los valores históricos sin versión del motor quedan invalidados para interpretación científica."
)


def elementos_no_parametrizables(smiles: str) -> set[str]:
    """Los elementos del ligando que este cálculo no puede tipar.

    Devuelve un conjunto vacío cuando la molécula es tratable. Si el SMILES no
    se puede leer devuelve un conjunto vacío también: decidir que «no se puede
    parametrizar» por un fallo de parseo sería nombrar la causa equivocada, y
    el camino de abajo ya falla con su propio mensaje.
    """
    try:
        from rdkit import Chem
    except ImportError:
        return set()

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return set()
    presentes = {atomo.GetSymbol() for atomo in mol.GetAtoms()}
    return presentes - ELEMENTOS_PARAMETRIZABLES


def motivo_de_no_parametrizable(elementos: set[str]) -> str:
    """El mensaje que lee quien pulsó el botón. Nombra la causa, no el síntoma."""
    lista = ", ".join(sorted(elementos))
    return (
        f"El motor MM-GBSA legacy (retirado de producción) no puede parametrizar "
        f"esta molécula: contiene {lista}. "
        f"Este motor asigna al ligando tipos de átomo de la biblioteca de proteína "
        f"de AMBER14, que no tiene ninguno para esos elementos (a diferencia de los "
        f"campos de ligando del cálculo externo de destino, como OpenFF 2 Sage o GAFF2). "
        f"Hacen falta parámetros de ligando (GAFF2 vía antechamber, u OpenFF), que no forman "
        f"parte de esta instalación. El resto de la evaluación —acoplamiento, "
        f"poses y controles físicos— no depende de MM-GBSA y sigue siendo válido."
    )
