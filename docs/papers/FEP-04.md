---
titulo: "Una pose que sabe cuándo no confiar en sí misma"
entradilla: "En un análisis retrospectivo de la piscina de poses de MolFlex, la precisión top-1 fue 0.330 en los 200 complejos analizables y 0.620 en los 50 con menos modos empatados. El resultado está pendiente de calibración y validación en el flujo de producción de Vina."
---

Quien recibe una pose de docking tiene que decidir si vale la pena trabajar a partir de
ella. Este experimento pregunta si la distribución de las alternativas permite detectar
los casos en los que conviene revisar la pose principal.

## La pregunta

El análisis usa retrospectivamente la piscina de poses que generó MolFlex. Para cada
complejo se consideran las poses de esa piscina, sus puntuaciones y cuánto se parecen
entre sí. La hipótesis es que esa información permite ordenar los casos según el riesgo
de que falle la pose principal.

Se midieron tres señales, todas calculables **sin conocer la respuesta** y sin entrenar
ningún modelo:

- el **margen de score** entre modos geométricamente distintos;
- la **dispersión del top-5**, es decir cuánto se dispersan las cinco mejores poses;
- el número de **modos empatados** dentro de 1 kcal/mol.

## Qué pasó

De los 203 complejos, 200 fueron analizables y su precisión top-1 global fue **0.330**.
Al ordenar esos mismos casos por cada señal, la precisión de los 50 mejor clasificados
fue la siguiente.

| Señal | Precisión al 25% más confiable |
|---|---:|
| Modos empatados a 1 kcal/mol | **0.620** |
| Margen de score | 0.600 |
| Dispersión del top-5 | 0.580 |

Los intervalos de Wilson de los dos extremos apenas se tocan —[0.269, 0.398] contra
[0.482, 0.741]—, así que la separación no es ruido.

Lo que hace que esto importe es que las tres señales son **gratis**. Se calculan de poses
que ya se generaron. No hay modelo que entrenar, ni información cristalográfica, ni un
segundo pase de cómputo.

## El segundo hallazgo, que era un efecto colateral

Midiendo lo anterior apareció algo con consecuencia más inmediata:

| Qué se entrega | Precisión |
|---|---:|
| Top-1, una sola pose | 0.330 |
| Top-5, cinco alternativas | **0.465** |
| Oráculo (la mejor pose que existe entre las generadas) | 0.615 |

Entregar cinco candidatas en vez de una sube la cobertura útil **13 puntos** sin tocar el
motor de búsqueda. Y el oráculo en 0.615 marca dónde está el techo: el material bueno ya
se está generando, lo que falla es escogerlo.

> Es un cambio de diseño, no de investigación: dejar de entregar una pose y empezar a
> entregar K con su confianza.

## Lo que este resultado no dice

Tres límites, declarados aquí porque forman parte del resultado:

1. **La curva es optimista.** Las señales se observan sobre los mismos datos donde se
   mide su utilidad. Un uso real exige calibrar en `train` y medir en `val`/`test`, y ese
   experimento todavía no se ha hecho.
2. **A cobertura del 25% quedan n=50**, con un intervalo de confianza de ±13 puntos. La
   *forma* de la curva es sólida; el valor puntual de 0.620 no lo es.
3. **Las tres señales no se combinaron.** Se midieron por separado.

Y una nota posterior que conviene leer junto a este resultado: `FND-03` midió después que
la varianza entre semillas llega a 4 Å de rango en algunos complejos. Una confianza
honesta debería incorporar repeticiones, y esta no lo hace.

## Por qué está en la columna de la izquierda

El resultado identifica señales candidatas para decidir cuándo revisar una pose. Aplicar
una regla de abstención a las corridas de Vina en MolDesign requeriría calibrarla y medirla
en datos independientes del flujo de producción.

## Correcciones

**2026-10-22**, a raíz de la Fase B de la auditoría científica (fase 1b del plan de arreglos,
`docs/102_FASE_1B_CORRECCIONES.md`). Ninguna cifra cambia.

- SCI-B-045. El sello de este experimento acredita el productor y deja recalcular los agregados
  desde los `per_complex` guardados, pero no fija con hash los insumos de la extracción
  molecular (las poses `conf*.out.pdbqt`, `index_map.json`, el SDF cristalográfico ni las
  versiones de los paquetes). Lo que se reproduce son los agregados a partir de las filas por
  complejo, no las filas desde las fuentes crudas. Desde el 2026-10-23, los experimentos nuevos
  se sellan con `scripts/sellar_experimento.py`, que exige entradas, salidas y versiones; este
  sello no se rehace.
