# El editor guarda un molfile como si fuera el SMILES (2026-12-29)

**Estado: corregido en el código; ver «El arreglo».** Diagnosticado sobre `8bc23a6f` (rama `linux`) y sobre `db19aea5`,
la versión anterior. Todas las pruebas se hicieron sobre copias; el caso del propietario no se tocó.

## Lo que se ve

Al abrir un caso ya evaluado y pulsar el botón del visor 2.5D mientras el editor termina de cargar:

- el campo SMILES pasa a mostrar `-INDIGO-12292606292D 13 13 0 0 0…`;
- el caso avisa: «Hay evidencia recuperable, pero no se puede confirmar que esta corrida corresponda a la hipótesis
  actual»;
- el visor 2.5D responde con un error (`POST /chem/elevacion` → 422), porque recibe ese texto como SMILES.

## Lo que pasa

1. Al cargar, el editor pide a Ketcher el SMILES (`getSmiles`). Al abrir el visor, `abrirVisor` pide el molfile
   (`getMolfile`).
2. ketcher-standalone 3.18.0 empareja cada respuesta del worker de Indigo sólo por el dibujo de entrada
   (`msg.inputData === struct`, en `convert`). No mira el formato pedido. Con las dos peticiones en curso sobre el mismo
   dibujo, **la primera respuesta contesta a las dos**.
3. Si el molfile llega primero, `leer` (`KetcherEditorInner.tsx`) lo recibe como SMILES. Es distinto del último SMILES
   conocido, así que lo trata como una edición y lo guarda en `inputs.ligand.inputSmiles`.
4. Como el ligando «cambió», el caso retira su comprobación previa (`inputsAffectRun`), y con ella la huella. La corrida
   conserva la suya, pero ya no hay con qué compararla.

## La huella no cambió con la versión nueva

Con el SMILES original y la configuración guardada, el backend instalado calcula `sha256:ea44e03b…`, idéntica a la que
guardó la corrida del 2026-12-25. Con el molfile en su lugar da `sha256:dadd0a95…` y el bloqueante
`LIGANDO_SMILES_VALIDO`.

## Medidas

Export de producción, Chromium sin ventana, backend instalado en otro puerto con una copia de los datos.

| Prueba | Resultado |
|---|---|
| Abrir el caso sano sin pulsar 2.5D | SMILES y huella intactos, sin aviso |
| Pulsar 2.5D justo tras la primera lectura del SMILES, versión nueva | dañado 5 de 5 |
| Lo mismo en la versión anterior | dañado 5 de 5 |
| Pulsar en 7 momentos repartidos por la carga, sin forzar la coincidencia | dañado 1 de 7 |
| Evaluar el caso dañado tal cual | no se ejecuta: «el SMILES del ligando no es válido» |
| Reescribir el SMILES, sin evaluar | el SMILES vuelve; el aviso sigue |
| Reescribir el SMILES y evaluar (Vina real) | huella `ea44e03b…`, −5,85 kcal/mol como la original, sin aviso |

El fallo es, por tanto, **anterior al rediseño 2.5D**. En las pruebas cronometradas, las lecturas se cruzaron cuando la segunda petición salió entre
47 y 70 ms después del molfile, y no cuando salió a los 189 ms o más.

En la sesión real, el registro del backend y el `case.json` coinciden con esto: el caso se guardó con el molfile a las
06:29:08.727 y el primer 422 llegó a las 06:29:09.313, unos 16 s después de lanzar la aplicación. El sello de Indigo
dentro del molfile (`12292606292D`) es de ese mismo minuto.

## Alcance

- Se pierde: el SMILES escrito, el canónico y el resumen de la comprobación previa del caso.
- No se pierde: la corrida, sus poses, su afinidad, su huella ni el SMILES con el que se lanzó (`runs[].ligandSmiles`).
- `.case.json.bak` guarda la versión sana sólo hasta el siguiente guardado del caso.
- El mismo cruce puede darse con la captura del editor para MolChat, que también llama a `getMolfile`. Deducido del
  código, no probado.
- En orden inverso, el visor recibiría un SMILES como molfile y usaría el dibujo de RDKit. Deducido, no probado.

## El mismo fallo, entre dos casos

El worker de Indigo es uno para toda la página, pero cada editor crea su propio `IndigoService`, que se queda con
`worker.onmessage`. La respuesta de una carga (`layout`) no se comprueba en absoluto. Si se cambia de caso mientras se
carga la molécula del primero, **el editor del segundo recibe la molécula del primero**: el campo SMILES dice `c1ccncc1`
(piridina) y el lienzo muestra la aspirina del otro caso. Quien edite ese dibujo guardaría la molécula equivocada.

Reproducido en Chromium con el código anterior al arreglo, reteniendo 6 s la primera carga para imitar una molécula
lenta. Sin retenerla no ocurrió: la aspirina se carga antes de que se monte el segundo editor.

También ocurre sin retener nada, con una molécula que tarda por sí misma: un dendrímero de 476 átomos (634 caracteres de
SMILES). En Chromium, al pasar de él al caso «piridina» a los 0,5, 1,5 y 3 s, el lienzo de la piridina acabó con los 476
átomos las 3 veces. Son raras: Indigo coloca en menos de medio segundo la vancomicina, la ciclosporina y un péptido de
100 residuos (medido en Node), y en 6,7 s este dendrímero.

## Sin confirmar

En 2 pruebas en las que el molfile salió antes de la primera lectura del SMILES, no se registró la segunda lectura en
los 24 s siguientes. Podría dejar el editor sin avisar de los cambios. En 10 intentos posteriores no se repitió ese
orden, y en todos ellos dibujar después actualizó el campo.

No probado: Windows. En la ventana instalada se probó después, junto con el arreglo.

## El arreglo

1. **Una petición a Indigo cada vez** ([`indigoEnFila.ts`](../../frontend/lib/indigoEnFila.ts)). Un solo servicio para la
   página y una fila por la que pasan todas sus operaciones, también las que Ketcher hace por su cuenta. El worker da una
   respuesta por petición y en orden: con una sola en curso, la que llega es la suya. Quita la causa de los dos cruces.
2. **Las lecturas comprueban el formato** ([`lecturasDeKetcher.ts`](../../frontend/lib/lecturasDeKetcher.ts)). Un molfile que
   llegue como SMILES es un fallo, y el editor vuelve a leer.
3. **El caso no acepta un ligando de varias líneas** (`setInputs`, en `CaseContext.tsx`), venga de donde venga. Conserva el que
   tenía y lo dice. Lo que la persona teclea va en una línea y se sigue guardando tal cual.

La fila no tiene plazo: soltar la siguiente petición porque una va lenta volvería a tener dos en curso. Si Indigo no
llegara a cargar, el editor no respondería, igual que antes.

El arreglo no toca los casos ya dañados: su SMILES original sigue en `runs[].ligandSmiles`, y de ahí se recupera, si
alguien lo pide.

### Recuperar un caso dañado (2026-12-30)

Al abrir un caso con un molfile donde va el SMILES, Evaluación lo explica y ofrece «Recuperar SMILES»
([`RecuperarLigando.tsx`](../../frontend/components/evaluation/RecuperarLigando.tsx)). El botón devuelve el SMILES de la
corrida más reciente que lo guardó y repite la comprobación previa, para que el caso vuelva a reconocerla. No evalúa ni
toca las corridas, y sin pulsarlo el caso no cambia.

- **Antes de pulsar, compara** el dibujo guardado con la molécula de la corrida (RDKit, con la estereoquímica, por
  `POST /chem/elevacion`). Si no coinciden, pudo cambiarse después de evaluar: lo advierte y el botón lo dice.
- **Sin ninguna corrida con SMILES no hay botón.** El dibujo sigue en el lienzo, y se pide escribir el SMILES.
- **El otro daño, la molécula de otro caso, no se detecta:** no se distingue de una que la persona cambió a propósito.
- La disposición del caso, si la tenía, se retiró al dañarse y no vuelve sola; sigue en su historial.

En la ventana de Tauri compilada (WebKitGTK, motor empaquetado), con tres copias dañadas:

| Copia | Resultado |
|---|---|
| El caso del diagnóstico | «es esa misma molécula»; al pulsar, SMILES y huella `ea44e03b…` como la corrida. En `case.json` sólo cambian `inputs`, `preflight` y las fechas. El visor 2.5D vuelve a abrir |
| Con una corrida de otra molécula | Lo advierte y el botón dice «Recuperar de todos modos» |
| Sin corridas | Sin botón; el lienzo conserva la aspirina |

Mirar las dos últimas sin pulsar no cambió su molfile. No se probó en Windows.

### Pruebas

| Prueba | Qué fija |
|---|---|
| `lib/__tests__/indigoEnFila.test.ts` | El servicio real de ketcher-standalone sobre un worker simulado. Dos de ellas corren sin la fila y demuestran que ahí las respuestas se cruzan |
| `lib/__tests__/lecturasDeKetcher.test.ts` | Qué se acepta como SMILES. Falla si algún archivo lee a Ketcher o crea su servicio sin pasar por estas barreras |
| `KetcherEditorInner.test.tsx`, `CaseContext.test.tsx`, `peticionDesdePreparacion.test.tsx` | Un molfile no llega al caso, no borra su comprobación previa y no se enseña como SMILES |
| `e2e/editor-lecturas-cruzadas.spec.ts` | Ketcher e Indigo reales en el navegador, en el instante exacto de cada cruce |
| `RecuperarLigando.test.tsx`, `CaseEvaluationRunner.test.tsx`, `e2e/editor-recuperar-smiles.spec.ts` | A quién se le ofrece recuperar, qué se le dice, y que recupera sin evaluar ni tocar las corridas |

Las pruebas nuevas de la tabla se pasaron también al código anterior: las dos del navegador fallan, cada una con su
cruce, y las cuatro de componentes, también. Con el arreglo, las del navegador pasan 6 de 6 (3 repeticiones de cada una).

24 cambios de caso en Chromium, export de producción:

| | Antes | Ahora |
|---|---|---|
| Nodos y oyentes tras 4, 14 y 24 cambios | 2519 y 1792, sin crecer | 2516 y 1796, sin crecer |
| De pulsar el caso a la primera lectura del SMILES, mediana | 1338 ms | 1217 ms |

**En la ventana instalada (Tauri, WebKitGTK), con una copia de los datos.** Se manejó por accesibilidad (AT-SPI): abrir dos
casos por turnos y pulsar 2.5D entre 0 y 300 ms después de encontrar el botón.

| Binario | Resultado |
|---|---|
| Anterior (`8bc23a6f`) | se dañaron los dos casos, al 5.º y al 9.º intento de cada uno |
| Con el arreglo (`1d13b7cd`) | 72 aperturas (36 por caso), ningún daño |

Un caso dañado no se recupera, así que del binario anterior sólo cuentan esos dos daños. Con el arreglo, además, escribir un
SMILES se guarda, y evaluar de nuevo la aspirina (Vina real) da −5,85 kcal/mol y la huella `ea44e03b…`, como la corrida
del 2026-12-25.

**Cambio de caso con el dendrímero, con el arreglo.** En Chromium, 3 de 3 con la piridina en su sitio. En la aplicación
instalada del propietario, donde el dendrímero tarda unos 15 s en aparecer, 7 cambios a los 2, 3, 4, 7, 9, 11 y 13 s:
los 7 con la molécula correcta en el lienzo, en el campo y en el disco. Mientras Indigo termina la molécula anterior, el
lienzo del caso nuevo espera vacío (hasta 12,5 s): el worker es uno y no se le puede interrumpir.

`resistencia.mjs` no se pasó: su cápsula sólo corre en Windows. No se probó en Windows; el arreglo no usa nada propio de
una plataforma.
