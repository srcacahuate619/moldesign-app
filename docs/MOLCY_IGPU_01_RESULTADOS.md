# MOLCY-IGPU-01 — vídeo de Molcy en gráficos integrados: resultados

**Estado:** cerrado por el propietario el 2026-12-22 a las 06:30 con estos resultados.
**Decisión según el pre-registro: NO_GO por tiempo** en la Radeon Vega 3. La gráfica **es estable y
dibuja bien**; lo que no da es la velocidad. Nada de esto cambia todavía el producto: lo que se
haga con la decisión está en [Qué queda abierto](#qué-queda-abierto).

Pre-registro, enmienda 1 (arnés) y enmienda 2 (decisión del propietario tras A1, que convirtió los
brazos en muestras de tiempo fijo sin cierre de marca y fijó 60 min de presupuesto):
[MOLCY_IGPU_01_PREREGISTRO.md](MOLCY_IGPU_01_PREREGISTRO.md). Equipo: Ryzen 3 3200U + Radeon Vega 3
(Raven, 3 CU, 2 GiB UMA), Ubuntu 24.04, Mesa 25.2.8, Blender 5.2.2, Molecular Nodes 520.3.0.
Caso: 3F75 + aspirina, escena «resultado», presentación por defecto.

## Medido

Render principal, segundos por fotograma = mediana de los intervalos entre PNG consecutivos (sin el
primero). Proyección = esa mediana × fotogramas únicos del formato completo (medidos con
`-SoloConstruir`), **sin** construcción, codificación ni cierre: favorece el GO.

| Brazo | Formato | PNG en la muestra | s/fotograma | Umbral (1800 s) | Proyección del vídeo completo | Válida | Kernel | VRAM / GTT pico | CPU máx. |
|---|---|---:|---:|---:|---:|---|---:|---|---:|
| A1 | previsualización 720×720, 48 muestras | 90 (completo) | 4,14 | — | — | sí | 0 | 1730 / 124 MiB | 84 °C |
| A2 | horizontal 1920×1080, 64 muestras | 49 (600 s) | **13,70** | ≤ 3,90 | **≈ 106 min** | sí | 0 | 1947 / 241 MiB | 82 °C |
| C | horizontal al 67 % (1286×723), 32 muestras | 165 (720 s) | **4,49** | ≤ 3,90 | **≈ 35 min** | sí | 0 | 1860 / 162 MiB | 86 °C |
| A3 | vertical 1080×1920, 64 muestras | 41 (480 s) | **13,07** | ≤ 6,14 | **≈ 64 min** | sí | 0 | 1945 / 250 MiB | 85 °C |
| B | previsualización, Cycles CPU, 3 hilos | 12 (480 s) | 35,44 | cociente | — | **no** | 0 | — | 84 °C |

Fotogramas únicos del formato completo: horizontal 462 (620 con pausas), vertical 293 (444),
previsualización 90. El cierre de marca de A1 se midió a **5,73 s/fotograma** a 720×720 (más caro que
la escena) y se detuvo en 79 de 108 por decisión del propietario.

## Criterios

1. **Termina bien — sin evaluar.** No hay MP4 en ningún brazo (sin cierre no hay vídeo de Molcy). En
   Linux, la cadena codificar → sellar → postcheck **no se ha ejecutado nunca**.
2. **Tiempo — falla.** A2 3,5 × el umbral, A3 2,1 ×, y la variante reducida C un 15 % por encima.
   Como la proyección deja fuera construcción, codificación y cierre, el fallo es conservador; con
   muestras, el pre-registro ya decía que un NO_GO por tiempo es concluyente.
3. **Cociente CPU/GPU — sin evaluar.** B salió inválida (Gwenview, kioslave y docker por encima del
   50 % de un hilo en 39 de 231 muestras); su repetición la detuvo el propietario al minuto, sin
   medida. Orientativo, con la contaminación inflando el tiempo de la CPU: 35,44 / 4,14 ≈ 8,6 ×.
4. **Imagen — pasa en lo medido.** Ningún PNG uniforme en los 345 de GPU; inspección de cuadros:
   receptor completo, ligando y líneas de contacto visibles en A1, sin materiales rosas ni cuadros
   negros, y C (32 muestras) sigue limpia. Los rótulos de pantalla van en otra capa que no se llegó a
   rendir.
5. **Estabilidad — pasa.** Ninguna línea de error `amdgpu` ni OOM en el kernel en ninguna ventana;
   RAM disponible mínima > 10 GiB; CPU ≤ 86 °C con el cargador conectado. **A 1080p la VRAM dedicada
   se agota** (1947 de 2048 MiB) y Blender desborda a la memoria compartida (GTT, 241–250 MiB).

Observación sin criterio: la GPU estuvo ocupada al 90–94 % de media en todos los brazos EEVEE; el
cuello de botella es la Vega 3, no los 2 hilos de CPU que da el producto.

## Límites

- Un equipo y de lo más bajo que hay (2019, 3 CU). Las integradas actuales (Radeon 680M/780M, Intel
  Xe/Arc) son varias veces más rápidas: **este NO_GO no se extiende a ellas sin medirlas**.
- Linux con Mesa. **Windows no está cubierto** (otros controladores).
- Un receptor pequeño (1696 átomos); uno grande sería más lento, lo que no cambia un NO_GO.
- Las muestras son los primeros planos de cada guion, no fotogramas repartidos por el vídeo.

## Qué queda abierto

Decisiones del propietario, en este orden natural:

1. **Producto en `main`:** hoy el vídeo se ofrece a toda GPU que pase el sondeo EEVEE de 8×8. Con un
   NO_GO por tiempo (no por estabilidad), el pre-registro apunta a **avisar con una estimación y pedir
   confirmación** antes que a bloquear. Falta decidir cómo reconocer una integrada (el nombre del
   renderizador no basta; la VRAM dedicada pequeña o la memoria unificada son candidatas) y qué
   estimación enseñar (el producto ya estima por historial para la CPU).
2. **Molcy en Linux (rama `linux`):** el motor corre (humo `-SoloConstruir` y render EEVEE medidos
   aquí). Falta portar el lanzamiento: `renderer._ejecutar` llama a PowerShell; `installation.py` y
   `autodeteccion.py` esperan `blender.exe`; el tope de CPU del `JobObject` necesita su equivalente
   (`systemd-run --user --scope -p CPUQuota=…` funcionó en este equipo), y la cadena de salida no se
   ha probado. La traducción de `correr_caso.ps1` a bash del arnés es la base.
3. **Más evidencia, si se quiere un GO en algún sitio:** un vídeo completo con cierre en una
   integrada actual, y la misma medida en Windows.

## Evidencia

En el equipo de medida (no versionada): `~/proyectos/molcy-igpu-01/resultados/` con `RESULTADOS.md`,
un MP4 de revisión por brazo (armado con sus PNG: **no son vídeos de Molcy**, sin cierre ni rótulos),
tres cuadros por brazo, las medidas y las muestras cada 2 s. Arnés en `~/proyectos/molcy-igpu-01/herramientas/`:

| Fichero | SHA-256 |
|---|---|
| `preparar_caso.py` | `36a68f5e9de1f3c9db6e527d49e32f02caca39ac1286b9c9f438a231fccf9b45` (= pre-registro) |
| `correr_caso.sh` | `433b36c74b128756c5ef3420811dc47438efc7063dea4e813cb48dec0427381b` (= pre-registro) |
| `medir.py` | `0376d30fd469db0635a154d3002080a1b45313f115d3e29f611d691d0c27d458` (= enmienda 2) |
| `verificar_brazo.py` | `00bcf74c52aa0e5f2cc98e05d9a551e6d8e22c21d1fe781ecdf8bd586bd40020` (no llegó a usarse: el criterio 1 quedó sin MP4 y el 4 lo calcula `centralizar.py`) |
| `centralizar.py` | `d48611b394e5eca1d273561041bc3e6c821ea49b2c866413565c8ec0279003b5` (análisis) |
