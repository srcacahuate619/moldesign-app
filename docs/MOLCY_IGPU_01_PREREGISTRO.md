# MOLCY-IGPU-01 — vídeo de Molcy en gráficos integrados: pre-registro

**Estado:** pre-registrado el 2026-12-22, **antes de cualquier render cronometrado**. No cambia el producto.
Los umbrales los fijó el propietario antes de medir. Este documento se commitea antes de la primera
medida; los resultados irán en un documento aparte que enlace a éste, sin editar lo de aquí.

**Antecedentes:** [Molcy: recursos y límites](93_MOLCY_RECURSOS_Y_LIMITES.md) (fila «CPU con gráficos integrados»:
*«No se dispone de equipo integrado ensayado»*), [port a Linux](103_PORT_LINUX.md).

## Punto de partida (leído en el código, no medido)

En `main` 68b0e49b el vídeo de Molcy **ya se ofrece** a toda GPU que pase el sondeo EEVEE de 8×8
(`renderer.SONDEO_GPU` → `gpu_disponible`). Desde que la interfaz omite `gpu_vram_mib` (campo
`deprecated` en `NuevoTrabajo`, «Blender gestiona la VRAM automáticamente») no queda ninguna
vigilancia de VRAM en el camino por defecto, y `gpu.py` sólo sabría vigilar NVIDIA. Un equipo con
sólo gráficos integrados recibe hoy el botón de vídeo **sin evidencia de que termine en un tiempo
razonable ni de que no desestabilice el equipo**. En Linux Molcy no corre todavía: `correr_caso.ps1`
necesita PowerShell.

Por eso la pregunta de producto es: **¿se mantiene el vídeo en integradas (y se habilita en Linux),
se limita a una variante reducida, o se restringe?**

## Equipo y software

| | |
|---|---|
| CPU | AMD Ryzen 3 3200U (2 núcleos / 4 hilos, 15 W), portátil **con el cargador conectado** |
| GPU | AMD Radeon Vega 3 (Raven, 3 CU), 2048 MiB de VRAM reservada de la RAM (UMA) + GTT 6957 MiB |
| RAM | 13 GiB + 10 GiB de swap |
| SO | Ubuntu 24.04, kernel 6.8.0-155, Mesa 25.2.8 `radeonsi` (OpenGL 4.6, ACO) |
| Blender | 5.2.2 LTS `linux-x64`, SHA-256 `84098912…6a168`, de `blender-5.2.2.sha256` oficial (el mismo fichero da el `windows-x64.zip` que fija `installation.py`) |
| Molecular Nodes | 520.3.0, instalado con `--command extension install -s -e blender_org.molecularnodes` (lo que hace `addon.py`) en un perfil aislado. **Desviación declarada:** las medidas del doc. 93 usaron 520.2.0; el catálogo oficial ya sirve 520.3.0 y el producto instalaría la misma |
| Sondeo de Molcy | `MOLCY_EEVEE_OK`, `gpu_vendor` = AMD; sin Cycles en GPU (HIP no carga en Raven) |

## Caso

- Corrida de la puerta de evaluación del build del 2026-12-22T10:33:45Z: receptor **3F75** cadena A
  (1696 átomos en `prepared.pdb`), aspirina, Vina exhaustividad 8, 9 poses, semilla 42. Guardada en
  Moldex con `Repository.save_evaluation_run` (lo que hace «Guardar en Moldex»).
- Escena «resultado», sujeto `pose_evaluada`, guion `sitio_activo`, presentación por defecto.
- Paquete armado con el código del producto: `_evidencia` + `_escribir_paquete` del router,
  `presentacion.guardar` y `renderer.entorno`. `MANIFEST.sha256` del paquete:
  `fb7afec0…7e45`.
- Lanzador: traducción literal de `correr_caso.ps1` a bash (mismos pasos, argumentos, marcas y
  códigos). Humo previo sin render (`-SoloConstruir`): `CONSTRUIDO_OK`, 90 fotogramas planificados.

Arnés (fuera del repositorio, en el equipo de medida), con su SHA-256 al congelar:

| Fichero | SHA-256 |
|---|---|
| `preparar_caso.py` | `36a68f5e9de1f3c9db6e527d49e32f02caca39ac1286b9c9f438a231fccf9b45` |
| `correr_caso.sh` | `433b36c74b128756c5ef3420811dc47438efc7063dea4e813cb48dec0427381b` |
| `medir.py` | `41919e82fd7fdec51c4425ba8b08764b0a6323d7444f1fdfef853fdb8ea9e971` |

## Brazos

| Brazo | Formato | Motor | Qué responde |
|---|---|---|---|
| A1 | previsualización 720×720, 3 s (90 cuadros) + cierre | EEVEE, Vega 3 | funcionamiento básico; numerador del cociente |
| A2 | horizontal `biblioteca` 1920×1080, 30 fps, 22,7 s + cierre | EEVEE, Vega 3 | **umbral de tiempo del propietario** |
| A3 | vertical `social_vertical` 1080×1920, 30 fps, 12 s + cierre | EEVEE, Vega 3 | el otro formato final |
| B | previsualización, igual que A1 | Cycles CPU, hilos por defecto del producto (N−1 = 3) | denominador del cociente |
| C | horizontal reducida: mandos existentes del motor `resolucion` = 34 (→ 67 %, 1286×723) y `calidad` = 33 (→ 32 muestras); el resto, producción | EEVEE, Vega 3 | **sólo si A2 o A3 fallan únicamente por tiempo** |

Orden: A1, A2, A3, C (si procede), B. Cada brazo, una corrida. La caché del cierre de marca se
genera en la primera corrida de cada formato y su coste queda dentro del tiempo medido (es lo que
vive el primer usuario); se informa aparte por fases.

## Medida

- **Reposo antes de cada corrida:** CPU total < 15 % durante 60 s seguidos.
- **Tiempo:** reloj de pared desde el lanzamiento hasta la salida de `correr_caso.sh` (incluye
  construcción, render, cierre, contraste, codificación, sello y postcheck). Fases desde
  `_molcy_estado.log`.
- **Cada 2 s:** CPU de la corrida y de procesos ajenos, ocupación de la GPU, VRAM y GTT usadas, RAM
  disponible, swap, temperatura y frecuencia de la CPU.
- **Tope:** 3600 s (2 × umbral). Si se alcanza, se mata la corrida y cuenta como fallo de tiempo.
- **Validez:** una corrida es inválida si en más del 10 % de las muestras los procesos ajenos usan
  más del 50 % de un hilo. Una corrida inválida se repite; no se promedia con nada.

## Criterios (congelados)

1. **Termina bien:** código 0, `ENCODE_VERIFICADO`, `SELLO_OK`, postcheck ejecutado; el acta dice
   `BLENDER_EEVEE` (A, C); `cierre.verificar` del backend pasa sobre el MP4; el SHA-256 del acta
   coincide con el MP4.
2. **Tiempo:** A2 ≤ **1800 s** y A3 ≤ 1800 s (umbral del propietario: ≤ 30 min por vídeo completo).
3. **Cociente:** fase de render principal (INICIO → `MAESTRO_OK`) de B ≥ **3 ×** la de A1.
4. **Imagen:** ningún PNG del render principal uniforme (desviación típica de la luminancia
   < 2/255); inspección de tres cuadros por brazo (inicio, mitad, cierre): receptor y ligando
   visibles, rótulos legibles, sin materiales rosas, sin cuadros negros ni parpadeo.
5. **Estabilidad:** ninguna línea `amdgpu` de error (ring timeout, GPU reset, VM fault) ni OOM en
   el registro del kernel durante la corrida; RAM disponible mínima ≥ 1 GiB.

## Decisión

- **GO** — A1, A2 y A3 cumplen 1–5 → se mantiene el vídeo en integradas (con el tiempo medido
  como estimación visible) y se habilita en Linux portando el lanzador.
- **GO_VARIANTE** — A2 o A3 fallan sólo el criterio 2 y C cumple 1, 2, 4 y 5 → en integradas el
  vídeo horizontal sale en la variante reducida. Cambia el aspecto del vídeo: requiere además la
  aprobación visual del propietario sobre el MP4 de C.
- **NO_GO** — cualquier otro resultado → se restringe el vídeo en integradas (aviso con estimación
  y confirmación explícita, o bloqueo); el criterio que falló decide cuál.

## Enmiendas

Si el arnés falla por un error de traducción que no cambia lo medido (una ruta, una cita), se
corrige, se registra aquí como enmienda con el diff y el nuevo SHA-256, y se repite la corrida
afectada desde cero. Los umbrales, los brazos y los criterios no se enmiendan.

## Límites que ya se saben

- Un equipo, un receptor pequeño (1696 átomos), controladores Mesa en Linux. Un GO aquí **no
  acredita Windows**: los controladores de AMD e Intel en Windows son otros; antes de afirmar nada
  allí hace falta una corrida igual en una integrada con Windows.
- La Vega 3 (2019, 3 CU) es de lo más bajo que hay; las integradas actuales (Radeon 680M/780M,
  Intel Xe/Arc) son varias veces más rápidas. Un NO_GO acota el extremo bajo, no todas las
  integradas.
- Molcy sin la interfaz: el arnés llama al mismo código, pero no se mide la sesión de la aplicación
  ni su barra de progreso.

### Enmienda 1 (2026-12-22, antes de la primera medida)

`preparar_caso.py` calculó los hilos del motor con `renderer.entorno` mientras otra sesión ocupaba la
CPU (98,7 %), y el producto, que los ajusta a la carga del momento, dio 1 hilo. En reposo daría 2.
`medir.py` los recalcula **al lanzar, ya en reposo**, con el mismo código (`cpu.recursos` +
`cpu.validar_hilos`), y emula el tope duro del `JobObject` de Windows (`cpu_rate`, fracción de la
máquina) con la cuota de CPU de systemd (`systemd-run --user --scope -p CPUQuota=…`): 2 hilos →
200 %. B usa 3 hilos fijos, como decía la tabla de brazos («N−1 = 3»), sin pasar por
`validar_hilos`, que en esta máquina sólo los admite con la CPU al 0 %; es lo más favorable a la CPU
y, por tanto, conservador para el criterio 3. Sin otros cambios: 24 líneas de diferencia.
`medir.py` pasa a SHA-256 `6efb9ec8a9195aaf2cfd8e3c6bd9553aeb51af756bd4e7c643ebb124d4f315ec`.

### Enmienda 2 (2026-12-22 05:44, decisión del propietario DESPUÉS de ver A1)

**Esto no es una enmienda de arnés: cambia brazos y criterios, y se hace con un dato ya visto.** Se
deja escrita como desviación del pre-registro, no como parte de él.

Visto A1 (render principal 4,14 s/fotograma de mediana a 720×720; cierre de marca 5,73 s/fotograma,
detenido a 79 de 108), el propietario decide: **no renderizar el cierre de marca** y **un presupuesto
total de 60 min** para lo que queda. Los formatos completos no caben (proyección: varias horas), así
que los brazos pasan a ser **muestras de tiempo fijo del render principal**:

| Brazo | Tope | Fotogramas únicos del formato completo (`-SoloConstruir`) | Umbral equivalente a 1800 s |
|---|---|---|---|
| A2 horizontal | 600 s | 462 (620 con pausas) | ≤ 3,90 s/fotograma |
| C horizontal reducida | 720 s | 462 | ≤ 3,90 s/fotograma |
| A3 vertical | 480 s | 293 (444 con pausas) | ≤ 6,14 s/fotograma |
| B previsualización CPU | 480 s | 90 | cociente con A1 (criterio 3) |

- **Criterio 2 por proyección:** mediana de segundos por fotograma (hora de escritura de cada PNG, sin
  el primero) × fotogramas únicos ≤ 1800 s. Se ignoran construcción, codificación y cierre: la
  proyección **favorece** el GO.
- **Criterio 3:** mediana s/fotograma de B ≥ 3 × la de A1 (4,14 s).
- **Criterios 4 y 5:** sobre los fotogramas y la ventana medidos.
- **Criterio 1 no se puede evaluar** en ningún brazo (no hay MP4 sin cierre). Por eso, con estas
  muestras, **un NO_GO por tiempo es concluyente, un GO no lo es**: haría falta un vídeo completo.
- La muestra son los **primeros** planos de cada guion, no una muestra repartida por el vídeo; se
  declara como sesgo posible (en ambos sentidos).

Orden: A2, C, A3, B; si el presupuesto se agota, se para en el brazo en curso. `medir.py` añade
`--tope` y el ritmo por fotograma (18 líneas): SHA-256
`0376d30fd469db0635a154d3002080a1b45313f115d3e29f611d691d0c27d458`.
