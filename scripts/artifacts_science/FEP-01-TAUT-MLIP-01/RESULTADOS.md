# FEP-01-TAUT-MLIP-01 — Ranking energético de tautómeros (AIMNet2 + xTB GFN2-ALPB)

**Decisión:** `GO` · **Completados:** 302/302 ligandos `MULTIESTADO_REQUERIDO` de OpenFF (`FEP-08`), 0 errores, 1 518 tautómeros evaluados en 30.2 min (Google Colab NVIDIA L4).

## Resultados principales

| Modelo | Todos (n=302) Top-1 | Todos R@3 kcal/mol | Discrepantes (n=62) Top-1 | Discrepantes R@2 kcal/mol | Coincidentes (n=240) Top-1 | Colapso a 1 (≤3 kcal/mol) | Falsos descartes (≤3 kcal/mol) |
|---|---:|---:|---:|---:|---:|---:|---:|
| RDKit canónico (línea base) | 0,7947 | 0,7947 | 0,0000 | 0,0000 | 1,0000 | — | 62 |
| MMFF94s (gas) | 0,2285 | 0,2748 | 0,0161 | 0,0161 | 0,2833 | 0,7881 (prec. 0,202) | 219 |
| AIMNet2 ωB97M-D3 (gas) | 0,9801 | 0,9934 | 0,9355 | 0,9839 | 0,9917 | 0,9172 (275 ok / 2 err) | 2 |
| AIMNet2 + ΔG_solv ALPB(xTB) | 0,9834 | 0,9967 | 0,9355 | 1,0000 | 0,9958 | 0,9205 (277 ok / 1 err) | 1 |
| **xTB GFN2-ALPB(agua)** | **0,9834** | **1,0000** | **0,9355** | **1,0000** | **0,9958** | **0,8874 (268 ok / 0 err)** | **0** |

- **Transferencia protónica en optimización:** 2/1 518 tautómeros (0,13 %; ninguno era el curador ni el canónico: `pfkfb3__lig_26 T2` y `pfkfb3__lig_34 T2`).
- **Los 5 casos no Top-1 de `xTB GFN2-ALPB(agua)`** están todos a ΔE = 0,095–0,519 kcal/mol (equilibrios genuinos en 4 benzotriazoles/indazoles/bencimidazoles de `syk` y 1 quinazolinona de `tnks2`), por lo que la poda a ≤3 kcal/mol conservó el tautómero curado en 302/302 (100 %).
- **Impacto en `FEP-08` (369 ligandos):** la resolución a tautómero único pasa de **67/369 (18,2 %)** a **335/369 (90,8 %) a 3 kcal/mol** (y **347/369 = 94,0 % a 2 kcal/mol**), con 0 falsos descartes.

## Condiciones y límites declarados

1. **Geometría de partida de xTB:** `xTB 6.8.0 GFN2-ALPB(agua)` corrió como punto único sobre geometrías optimizadas con `AIMNet2` (`aimnet 0.2.6`). No demuestra por sí solo que `tools/xtb/xtb.exe` (6.7.1) sobre geometrías `MMFF94s` sin AIMNet2 alcance la misma precisión: requiere prueba local específica.
2. **Agrupamiento por serie:** los 302 ligandos provienen de 14 series congenéricas de OpenFF (los 62 discrepantes, de 4: `cdk2`, `cdk8`, `syk`, `tnks2`), no de 302 andamiajes independientes.
3. **Referencia:** la referencia es el tautómero elegido por los curadores expertos de OpenFF, no constantes experimentales de equilibrio en agua (p. ej. Tautobase).
4. **Respaldo íntegro fuera del repositorio:** `F:\Backups\moldesign-evidencia\2026-11-29-fep01-taut-mlip-01` (`tautomeros_mlip_ligero.zip`, SHA-256 `6149a3c2ac76f25f02e48495bce0e1d4a1e8acb82e95d2bdcf922fe825521f0c`).
