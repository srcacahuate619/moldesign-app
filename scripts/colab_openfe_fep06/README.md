# Experimento Colab 2 · Dry-run real de transferencia a OpenFE (`FEP-06-OPENFE-TYK2-DRYRUN-01`)

Primera ejecución real de energía libre relativa (**OpenFE + OpenMM CUDA**) a partir de **4 paquetes reproducibles
verificados exportados por MolDesign** sobre el ciclo cerrado de **TYK2 (4GIH)** (`lig_jmc_23`, `lig_jmc_27`,
`lig_jmc_28`, `lig_ejm_46`), contrastado contra el control positivo con poses curadas de OpenFF.

## Generar bundle y cuaderno en local

```powershell
.\python-embed\python.exe scripts\colab_openfe_fep06\preparar_bundle_openfe.py
.\python-embed\python.exe scripts\colab_openfe_fep06\construir_notebook_openfe.py
```

Salidas en `dist/colab_fep/`:
- `openfe_fep06_colab_bundle.zip`: los 4 ZIP reales verificados de MolDesign + control OpenFF + prerregistro + hashes.
- `openfe_fep06_tyk2.ipynb`: cuaderno de 6 celdas listo para Colab (GPU **A100** recomendada, o **L4**).

## Protección ante fallos y rescate de parciales (corridas desatendidas de 8+ h)

1. **Entorno aislado vía `micromamba` (`/content/openfe_env`):** no reinicia el kernel de Colab, instala `ambertools` y valida CUDA PME + AM1-BCC antes de empezar.
2. **Precarga AM1-BCC única (celda 4):** calcula cargas parciales una sola vez por ligando único en vez de repetir `sqm` 64–96 veces dentro de los workers.
3. **Concurrencia adaptada a GPU (`MODO_CONCURRENCIA = "auto_gpu"`):** corre `complex` en exclusiva (1 a la vez, 85–95 % de GPU) y evita mezclar `complex` con `solvent` (causa de los timeouts en T4 del 29/11).
4. **Resiliencia total ante fallos aislados (`CONTINUAR_SI_FALLA_UN_LEG = True`):** reintenta fallos numéricos con minimización reforzada, baja concurrencia ante OOM, prorroga +60 min si el leg sigue avanzando en disco/GPU y, si un leg falla definitivamente, guarda `ERROR.json` y pasa al siguiente sin detener las 8 h.
5. **Orden round-robin por réplica (`rep0` -> `rep1` -> `rep2`):** garantiza que, incluso si Colab desconecta a mitad, ya exista un **ciclo termodinámico cerrado de 4 aristas completo** en Drive.
6. **Guardado atómico con reintentos ante FUSE + resumen incremental (`progreso_resumen.json`):** `resultado.json`, `worker.log` y `COMPLETO.ok` respaldados primero en local y copiados a Drive vía `.parcial` + `os.replace`. Volver a ejecutar celdas 1–5 reanuda sin repetir ningún leg terminado.
7. **Celda 6 rescatable con parciales:** calcula cierre de ciclo, RMSE/MAE, gráfico comparativo, tabla de errores, manifiesto SHA-256 y `openfe_fep06_ligero.zip` con todo lo completado hasta el momento.
