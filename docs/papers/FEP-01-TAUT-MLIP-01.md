---
titulo: "¿Puede una energía elegir el tautómero de un ligando? Recupera la elección de los curadores de OpenFF, con geometrías de AIMNet2"
entradilla: "En los 302 ligandos de OpenFF que Preparación deja con varios tautómeros, la energía de xTB en agua sobre geometrías de AIMNet2 mantiene el elegido por los curadores dentro de 3 kcal/mol en 302 de 302. Mide acuerdo con los curadores, no equilibrio experimental, y el producto no lo usa."
---

**GO, con una condición abierta.** Se cumplieron los criterios del registro previo. El cálculo de xTB se hizo como punto único
sobre geometrías optimizadas con AIMNet2 en una GPU de Google Colab: **no está medido con el xTB que viaja en MolDesign ni sin
AIMNet2**, así que no se integra en el producto.

## Qué se midió

`FEP-01-DECL` dejó la mayoría de los ligandos con varios tautómeros declarados y ninguno elegido. Aquí se pregunta si una
energía puede descartar candidatos. La cohorte son 302 ligandos de OpenFF `protein-ligand-benchmark` (1 518 tautómeros), con la
enumeración del producto. La referencia es el tautómero que eligieron los curadores de OpenFF. En 240 coincide con el canónico de
RDKit y en 62 no.

| Modelo | Primero = curador (n = 302) | En los 62 discrepantes | Curador a ≤ 3 kcal/mol | Quedan con un solo candidato a ≤ 3 kcal/mol (correctos) |
|---|---:|---:|---:|---:|
| RDKit canónico (línea base) | 240 | 0 | 240 | no aplica |
| MMFF94s en gas | 69 | 1 | 83 | 238 (48) |
| AIMNet2 en gas | 296 | 58 | 300 | 277 (275) |
| AIMNet2 + solvatación ALPB de xTB | 297 | 58 | 301 | 278 (277) |
| xTB GFN2-ALPB en agua | 297 | 58 | 302 | 268 (268) |

La línea base acierta 240 y 0 por construcción: los dos grupos se definen por si coincide o no con el curador.

## Qué dice

- **Podar con la energía de xTB en agua no descartó ningún tautómero curado** a 3 kcal/mol, ni a 2. A 3 kcal/mol quedan 268
  ligandos con un único candidato, y es el del curador en los 268.
- **Los 5 casos en que el primero no es el del curador** están a 0,09–0,52 kcal/mol: cuatro de `syk` y uno de `tnks2`.
- **MMFF94s no sirve para esto:** deja fuera del margen de 3 kcal/mol el tautómero curado en 219 ligandos.
- Sumando los 67 ligandos que ya tenían un solo candidato, quedarían con uno 335 de 369 (90,8 %) a 3 kcal/mol, frente a 67
  (18,2 %). Es una proyección con esta referencia, no un estado del producto.

## Qué no dice

- **No dice qué tautómero domina en agua.** La referencia es una decisión de curadores, no constantes experimentales.
- **No son 302 casos independientes.** Vienen de 14 series de análogos, y los 62 discrepantes de sólo cuatro (`cdk2`, `cdk8`,
  `syk`, `tnks2`).
- **No dice que el producto pueda hacerlo hoy.** Las geometrías salen de AIMNet2, que no viaja en MolDesign, y el xTB medido es
  6.8.0; el empaquetado es 6.7.1. Falta medirlo con ese binario desde geometrías que el producto pueda generar.
- **No cubre la protonación**, que sigue siendo una decisión aparte.
- No demuestra que elegir el tautómero así cambie un resultado de docking ni de energía libre.

## Cómo reproducirlo

El experimento sellado está en `scripts/artifacts_science/FEP-01-TAUT-MLIP-01/`, con la cohorte congelada, el instrumento, las
versiones del entorno de Colab, una línea por ligando y las dos desviaciones declaradas: la plataforma y la paralelización a mitad
de la corrida. Los generadores del cuaderno están en `scripts/colab_tautomeros_mlip/`.
