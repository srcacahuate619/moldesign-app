# Experimento Colab 1 · Tautómeros con MLIP + xTB-ALPB (`FEP-01-TAUT-MLIP-01`)

Evalúa si un modelo energético en GPU (**AIMNet2 ωB97M-D3** + **xTB GFN2-ALPB en agua**) recupera el tautómero
curado por expertos de OpenFF (`FEP-08`, 302 ligandos `MULTIESTADO_REQUERIDO`, 1 518 tautómeros, 62 discrepantes
frente al canónico de RDKit) y permite podar candidatos fuera de 2–3 kcal/mol para elevar la resolución efectiva de
`FEP-01-DECL` (hoy en 19 %).

## Generar bundle y cuaderno en local

```powershell
.\python-embed\python.exe scripts\colab_tautomeros_mlip\preparar_bundle_tautomeros.py
.\python-embed\python.exe scripts\colab_tautomeros_mlip\construir_notebook_tautomeros.py
```

Salidas en `dist/colab_fep/`:
- `tautomeros_mlip_colab_bundle.zip` (~22 KB): cohorte congelada, prerregistro y hashes SHA-256.
- `tautomeros_mlip_fep01_fep08.ipynb`: cuaderno de 6 celdas listo para Colab (GPU **L4** o **T4**).

## Protección ante fallos (mismo patrón que el catálogo Molcy)

1. **Piloto primero (6 ligandos diversos):** si fallan más de 1 o ninguno completa, detiene el gasto antes de tocar el resto.
2. **Orden estratégico:** tras el piloto corren los **62 discrepantes** primero (~25–35 min); luego los 240 coincidentes.
3. **Checkpoint atómico doble en Drive:**
   - Por **tautómero**: `ligandos/<lig_id>/tautomeros_parciales.jsonl` (`flush` + `fsync`).
   - Por **ligando**: `resultado.json`, `geometrias_minimas.sdf` y `COMPLETO.ok` mediante `.parcial` + `os.replace`.
4. **Reanudación automática:** al volver a ejecutar la celda 5 tras una caída, salta todos los `COMPLETO.ok` y retoma
   incluso tautómeros ya terminados de un ligando interrumpido.
5. **Celda 6 siempre rescatable:** genera métricas, `resumen_tautomeros.json`, `manifiesto_sha256.json` y
   `tautomeros_mlip_ligero.zip` incluso sobre ejecuciones parciales.
