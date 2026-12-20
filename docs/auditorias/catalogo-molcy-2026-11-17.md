# Corrección y verificación del catálogo de escenas de Molcy

**Entrega del 17 de noviembre de 2026 · MolDesign para Windows · rama local `codex/release-hygiene`**

El catálogo de desarrollo pasó de 380 a 381 escenas, incluida 7SRQ. Molcy cargó las 381 y GNU sha256sum verificó sus 381 manifiestos. El ZIP de Colab instalado contiene los mismos archivos que se validaron en disco. Los 380 vídeos de la campaña anterior se conservan como resultados históricos. 7SRQ tiene escena y queda fuera de esa campaña de vídeo.

## Origen y alcance

El informe original (`<proyecto de vídeos>/colab-molcy-smoketest/catalogo/errores_moldesign_build_20261117.md`, fuera del repositorio) documentó que el exportador calculaba los hashes sobre texto con LF y Windows escribía geometría con CRLF. También encontró cambios en 131 receptores preparados, 14 ligandos del sitio y cajas, y 36 fichas de receptor. Son grupos solapados de la comparación histórica. La aplicación de escritorio construye su propio paquete por trabajo. El catálogo afectado se usa en desarrollo y en Colab.

El propietario eligió regenerar también 3RUT y 1KLI y repetir sus dockings, aunque cambiaran las poses de los vídeos históricos. Para 1AJ6 eligió omitir el docking interrumpido y conservar sus archivos en el respaldo.

## Cambios en el repositorio

| Commit local | Cambio |
|---|---|
| `879b6a8d` | El exportador escribe y firma los mismos bytes UTF-8. El manifiesto usa LF. Una prueba construye una escena y contrasta geometría, hashes de scene.json y manifiesto con los bytes del disco. |
| `bed08a5b` | El exportador de docking puede usar la traza del Vina instrumentado del producto. Guarda los PDBQT de entrada y distingue sus hashes de los PDB de origen. Calcula el RMSD en el marco del receptor. Prepara los temporales fuera del catálogo y publica el contrato tras completar el cálculo. Se corrigió además la mención fija a 380 entradas en las escenas. |
| `6568d2c1` | Sondeo, vídeo, fotos e instalación de Molecular Nodes comparten la exclusión de Blender dentro del backend. Un sondeo que necesita iniciar Blender mientras está ocupado lo comunica. Las pruebas cubren la exclusión y la cancelación durante la espera. |
| `d127ceb6` | Corrección tras la revisión. La razón de `metales_en_prepared` y `cofactores_en_prepared` vuelve a decir que `cofactors_whitelist` está vacía en la entrada; ninguna de las 381 autoriza especies. Se regeneraron los `scene.json` de las 381 escenas. La geometría y los manifiestos no cambiaron. |
| `59800eb1` | Corrección tras la revisión. Repetir un docking sustituye `docking/` y `docking.json` enteros, con el contrato al final. Antes, con `docking/` presente, la corrida nueva quedaba en `docking/molcy-dock-<aleatorio>/` junto a las poses viejas. Si el cambio falla a medias, vuelve lo anterior. |

La serialización se comprobó en pruebas del backend. Su alcance es una instancia de MolDesign. Los arreglos previos para cargas formales y hotspots ya estaban en `57eda19b` y el motor Molcy vendorizado en `995ef268` corresponde a `ddda09d`. Los cambios se mantuvieron en local. Los cambios ajenos en `docs/versions/1.0.4_cambios.md` y `frontend/next-env.d.ts` quedaron fuera de los commits.

## Dockings y alcance científico

Se usó Open Babel para preparar los PDBQT y AutoDock Vina 1.2.7 instrumentado, con exhaustividad 32 y la caja de cada escena. Se conservaron nueve poses finales y doce instantáneas de la réplica 0 por corrida. Las instantáneas describen estados de la búsqueda computacional. Cada docking.json identifica el binario, las entradas y las salidas por SHA-256.

| Receptor | Átomos preparados | Semilla | Hilos | Pasos totales | RMSD primera pose | Menor RMSD |
|---|---:|---:|---:|---:|---:|---:|
| 3RUT, FXR, receptor nuclear | 1.785 | 80360770 | 8 | 725.760 | 3,614 Å | 1,069 Å, pose 4 |
| 1KLI | 1.974 | 15611000 | 4 | 433.440 | 11,316 Å | 2,331 Å, pose 9 |

El RMSD compara todos los átomos pesados emparejados por nombre, sin superposición ni corrección por simetría. Con un umbral de 2 Å, 3RUT recuperó la pose del cristal por primera vez en la pose 3 (1,843 Å); la más cercana es la pose 4 (1,069 Å). Las nueve poses de 1KLI quedaron fuera. Open Babel infirió los enlaces desde el PDB y la protonación del ligando carece de validación independiente. El empaquetador histórico de 3RUT, localizado en otro proyecto del equipo, confirmó que su antiguo hash de receptor correspondía al PDBQT. Código histórico, fuera del repositorio: `<repositorio moldesign-molcy>/scripts/docking/empaquetar_vina_interna.py`.

## Controles sobre la entrega

- Se generaron las escenas en un directorio aparte, con cero abstenciones. Se comprobaron la identidad y los metadatos de cada receptor, la caja, el hash del catálogo y el de la estructura fuente.
- Los 381 manifiestos cubren 1.034 archivos de geometría. El motor excluyó los 39 hotspots ausentes del receptor preparado. Todas las cargas formales de deposited.pdb pasaron el control de formato.
- Para ambos dockings se comprobaron entradas, caja, poses, instantáneas y disponibilidad de la búsqueda en Molcy. Se recalculó independientemente el RMSD de cada pose.
- Pasaron 626 pruebas de Molcy, trazas de Vina y exportación, con 25 avisos. Se ejercitó además el modo anterior de muestreo independiente en una corrida corta de 1KLI.
- Se verificaron los 1.920 archivos originales contra el respaldo antes de sustituir el catálogo. El ZIP definitivo pasó el control CRC y la comparación byte a byte con los archivos instalados. Contiene 1.850 archivos de escena, 67 del motor y un inventario.

## Archivos y verificación independiente

Nada de esta tabla viaja con el repositorio: `dist/` está en `.gitignore` y las rutas de `D:` son de otra carpeta del equipo. Por eso se citan como rutas y no como enlaces.

| Material | Ubicación en el equipo de entrega |
|---|---|
| Catálogo instalado | `dist/scenes` |
| ZIP para transferir a otro equipo | `<proyecto de vídeos>/colab-molcy-smoketest/molcy_colab_catalogo.zip` |
| Instrucciones de Colab e historial de los vídeos | `<proyecto de vídeos>/colab-molcy-smoketest/catalogo/README.md` |
| Acta y registro de pruebas | `dist/qa_catalogo_20261117/validacion_final.json` · `dist/qa_catalogo_20261117/pruebas_final.log` · `dist/qa_catalogo_20261117/validacion_revision.json`, tras la revisión |
| Validadores usados | `dist/qa_catalogo_20261117/validar.py` · `dist/qa_catalogo_20261117/verificar_zip.py` |
| Respaldo anterior, incluido 1AJ6 | `dist/scenes_20260920` (directorio) · `dist/catalogo_20261117_respaldo.zip` (copia comprimida) |

Para revisar la entrega en otro equipo basta con copiar este informe y el ZIP. El ZIP vigente se rehízo tras la revisión, con los `scene.json` de `d127ceb6`, y su inventario registra el commit `59800eb1`. Mide **119.224.770 bytes**. Su SHA-256 completo es:

```text
dc761fbf755df12db5cae2a3cd7ea33bce242290b03ee4c45f3f5dc2cc0a0b05
```

El ZIP anterior, de `6568d2c1`, medía 117.434.454 bytes y su SHA-256 era `5834e8db…77cb`. Ya no corresponde al catálogo instalado.

En PowerShell, desde la carpeta de la copia, ejecutar `Get-FileHash .\molcy_colab_catalogo.zip -Algorithm SHA256` y comparar el resultado. Tras extraerlo, bundle_catalogo.json contiene los 381 identificadores y los hashes de sus scene.json. Dentro de cada carpeta escenas/<ID>, ejecutar `sha256sum --check MANIFEST.sha256` con GNU coreutils. Para revisar las dos corridas, abrir escenas/3RUT/docking.json y escenas/1KLI/docking.json y contrastar las rutas y firmas con los archivos del propio ZIP.

Para repetir la validación extensa en el equipo original, ejecutar desde la raíz del repositorio:

```powershell
.\python-embed\python.exe -B dist/qa_catalogo_20261117/validar.py dist/scenes
.\python-embed\python.exe -B dist/qa_catalogo_20261117/verificar_zip.py <proyecto de vídeos>/colab-molcy-smoketest/molcy_colab_catalogo.zip
```
