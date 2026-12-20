# FEP-01-TAUT-MLIP-01

Registro experimental generado por `scripts/experiment_manifest.py` (FND-01).
Este archivo se regenera desde `manifest.json`; no editar a mano.

## Hipótesis

¿Un modelo energético en GPU (AIMNet2 ωB97M-D3 en fase gas, xTB GFN2-ALPB en agua, y compuesto AIMNet2_gas + ΔG_solv_ALPB) recupera el tautómero elegido por los curadores de OpenFF en los 302 ligandos MULTIESTADO_REQUERIDO (y en especial en los 62 donde RDKit canónico discrepa), y permite podar candidatos fuera de 2–3 kcal/mol para elevar la resolución efectiva de FEP-01?

## Protocolo

Referencia: `Cohorte congelada de los 302 ligandos MULTIESTADO_REQUERIDO (1 518 tautómeros, 62 discrepantes curador vs canónico RDKit) de openforcefield/protein-ligand-benchmark (commit fd88824f, datos CC BY 4.0) enumerados localmente con backend/chem/declaracion_tautomeros.py (v2, RDKit 2025.09.6, maxTautomers=32). En Google Colab (NVIDIA L4, CUDA 13.0): 12 confórmeros ETKDGv3 -> top 3 MMFF94s deduplicados -> optimización geométrica con AIMNet2 (aimnet 0.2.6, ωB97M-D3, fmax=0.05 eV/Å, max_steps=150) + comprobación de conectividad H/pesados (detección de transferencia protónica) + puntos únicos xTB 6.8.0 GFN2 en gas y con solvatación implícita ALPB(agua) sobre las geometrías optimizadas con AIMNet2. Contraste de 4 modelos energéticos (MMFF94s gas, AIMNet2 gas, xTB GFN2-ALPB agua, AIMNet2_gas+ΔG_solv_ALPB) frente a la línea base RDKit canónico.`

## Gate

GO si algún modelo alcanza recall >= 0.90 del tautómero curado dentro de ΔE <= 3.0 kcal/mol en n=302, mejora Top-1 sobre RDKit canónico en los 62 discrepantes, mantiene recall >= 0.85 en los 240 coincidentes y reduce la mediana de candidatos supervivientes a <= 2 (con <= 5 % fallos técnicos). NO_GO si ningún modelo supera 0.80 de recall a 3.0 kcal/mol o >15 % de falsos descartes.

## Ambiente

- Sistema operativo: Windows (AMD64)
- CPU: 12 núcleos
- RAM total: 32659 MB
- GPU: NVIDIA GeForce GTX 1660 SUPER
- Python: 3.11.9
- Seeds: 42
- Git: rama `codex/release-hygiene`, commit `ebc1e78ba1df5c19bbc8fc8b81d02d6360d64f94`, dirty=True

## Estado

- Creado: 2026-11-29T07:45:34.151737+00:00
- Status: finished
- Decisión: GO
- Sellado: sí (2026-11-29T07:45:35.640600+00:00)
- Finalizado: 2026-11-29T07:45:37.783594+00:00
- Razón de la decisión: GO por todos los criterios del prerregistro sobre los 302 ligandos MULTIESTADO_REQUERIDO de OpenFF (0 errores, 1 518 tautómeros): xTB 6.8.0 GFN2-ALPB(agua) sobre geometrías optimizadas con AIMNet2 obtiene 302/302 (100.0 %) recall a <=2 y <=3 kcal/mol (0 falsos descartes), 297/302 (98.34 %) Top-1 (58/62 = 93.55 % en los 62 discrepantes donde RDKit canónico acierta 0/62, y 239/240 = 99.58 % en los coincidentes) y colapsa 268/302 (88.74 %) a un único tautómero (268/268 correcto a 3 kcal/mol), elevando la resolución a tautómero único en FEP-08 de 18.2 % (67/369) a 90.8 % (335/369). AIMNet2+ALPB da 99.67 % recall (1 falso descarte en anión syk) y MMFF94s queda refutado (27.48 % recall, 219 falsos descartes). Condición crítica: xTB corrió como single-point sobre geometrías AIMNet2; validar localmente con tools/xtb 6.7.1 sin AIMNet2 antes de integrar en producto.
- Hashes de dataset: 7 archivo(s) con SHA-256
- Hashes de assets: 5 archivo(s) con SHA-256

## Flujo de trabajo

1. `init`: crea este directorio con `manifest.json` prellenado y skeletons vacíos.
2. Ejecutar el experimento: escribir `metrics.json`, `per_complex.jsonl` y `failures.jsonl`.
3. `validate`: verifica `manifest.json` contra `manifest.schema.json`.
4. `seal`: registra los SHA-256 de datasets/modelos/binarios/assets y congela el manifest.
5. `finish`: escribe la decisión (GO/NO_GO/INCONCLUSIVE), la razón y la duración.
6. `maintain`: documenta de forma auditada los assets sellados que cambian tras el sello.

Después del `seal`, `validate` falla si cualquier archivo sellado cambia o desaparece.

## Inmutabilidad post-seal

- No se permite volver a sellar un experimento ya sellado (protege el cegamiento FND-05).
- `finish` y `maintain` son las únicas operaciones que modifican `manifest.json` después del sellado.
- `maintain` solo actualiza `assets_hashes` y registra cada cambio en `seal_maintenance`; datasets/modelos/binarios son inmutables.
- El README.md regenerado por `seal`/`finish`/`maintain` es la excepción documentada a la regla anterior.
- Los artefactos de producción permanecen fuera de este árbol (docs/49, sección 17).

## Archivos

- `manifest.json`: registro único del experimento (config, hashes, código, ambiente, salida).
- `metrics.json`: métricas agregadas del experimento.
- `per_complex.jsonl`: una línea JSON por complejo evaluado.
- `failures.jsonl`: una línea JSON por fallo.
- `README.md`: este archivo.
