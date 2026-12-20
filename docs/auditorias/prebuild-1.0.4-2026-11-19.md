# MolDesign 1.0.4: estado prebuild (2026-11-19)

**Rama:** `codex/release-hygiene`. **No se ha construido nada:** ni el export de producción, ni el instalador, ni el MSIX.
El siguiente paso es el build, después de la revisión a mano del propietario.

Este documento recoge lo que se cerró sobre el [reconocimiento de cierre del 2026-11-18](reconocimiento-cierre-1.0.4-2026-11-18.md),
lo que queda para mirar a ojo antes del build y los pasos del build en orden.

---

## 1. Lo que se cerró hoy

| Commit | Qué |
|---|---|
| `50901326`…`ccfd9230` | Lote 7 de la ronda de frontend, integrado por avance rápido (23 commits de `sol/frontend-1.0.4`). |
| `3c9d61d8` | Las copias de las licencias que viajan se regeneran del original. La privacidad en inglés deja de prometer un modelo local por omisión, y su guardián exige la frase en cada idioma. La nota de terceros corrige lo dicho sobre faster-whisper. |
| `6cd5ce01` | `next-env.d.ts` apunta a los tipos de `next build`: el árbol queda limpio para el build. |
| `771404aa` | El registro de 1.0.4 recoge el lote 7 y estos bloqueantes. |
| `cad06ce4` | **El dictado queda deshabilitado** (decisión del propietario): el modelo de voz no viaja y nada lo descarga. El endpoint responde 503 con el motivo y la sesión de MolChat deja de llevar el permiso `transcribe`. |
| `722186e9` | Acerca de, Legal y Registro: marcador de usuario traducido, Next.js 16.4.3, 381 receptores, sin referencias a 1.0.2, MolChat en el catálogo de software. `test-counts.json` pasa a 6022. |

Los cinco bloqueantes del §2 del reconocimiento quedan cerrados en el árbol.

## 2. Verificado sobre el árbol (sin construir)

- **Vitest completo:** 2814 pruebas en 295 archivos, todas en verde. `tsc` limpio. Control estricto de i18n en cero.
- **Contrato MSIX** (`msix/tests/test_msix_contrato.py`): 43 de 43.
- **`--check` de la CI** con python-embed, todos en verde:
  - documentación: enlaces, sellos, inventario del runtime;
  - pesos y frontera: pesos del stacking, pipeline de release, frontera de Open Babel, licencias de modelos;
  - dependencias: lockfile (174 paquetes), SBOM, manifiesto de rescoring;
  - contratos y conteos: OpenAPI y conteo de pruebas (6022).
- **Suite entera del backend** sobre `722186e9`, con python-embed: 5921 pasan, 102 saltadas, 2 xfail y 0 fallos (11:25).
- **Dictado:** 6 pruebas nuevas; con el dictado habilitado caen 4.

**No se ejecutó**, porque cada uno construye el export o el instalador:
- `build:desktop`;
- el recorrido del export en inglés;
- Playwright (`test:e2e`, `test:ux` y la pasada de T-04 sobre el árbol integrado);
- `smoke:prod`;
- `tauri:build`.

## 3. Para mirar a ojo antes del build

**Sin arreglar, a decidir:**
1. **Lotes muestra «QuickVina 2 · Próximamente»** (`frontend/app/evaluation/batch/page.tsx`, claves `lo_qvina_*` de
   `context/traducciones/lote.ts`). Contradice la decisión del 2026-10-07 que ya se aplicó en Evaluación. La propuesta es
   enseñar la tarjeta sólo al abrir una cohorte histórica que usó QuickVina, sin «Próximamente», y ajustar
   `app/evaluation/batch/__tests__/cohortes.test.tsx`.
2. **El micrófono de MolChat sigue visible.** El dictado está apagado desde el anfitrión. Quitar el botón exige un cambio en
   el repositorio de MolChat y volver a vendorizarlo; mientras tanto, al usarlo, MolChat dice que no pudo transcribir.
3. **Contrastes en tema claro que T-04 no mide:**
   - texto `hover:text-white` sobre los fondos que el tema claro pinta en blanco;
   - la insignia de seleccionado sobre la vista previa del receptor;
   - avisos con tonos de tema oscuro sin variante clara.

   La lista con archivo y línea está en el §3.2, punto 4, del reconocimiento.
4. **`docs/papers/FEP-04.md`** sigue sin decir que 0,330 → 0,620 sale de la piscina de MolFlex (pendiente desde `48bb003d`).
5. **Notas de 1.0.4 en Inicio** (`frontend/context/traducciones/inicio.ts`): siguen en los hitos del 24–26 de octubre.
6. **La web pública** (`site/index.html`) todavía anuncia «Lo nuevo en 1.0.2». El despliegue web va aparte.
7. **19 IDs de la auditoría UX** esperan decisión: IN-01, IN-05 e IN-06, entre otros (ver el registro de 1.0.4).
8. **`INVENTARIO-T04.md`** dice «92 muestras sin cociente». Hay que revisar la cifra tras el lote 7.

## 4. El build, en orden (cuando el propietario lo decida)

1. `npm --prefix frontend run test:ux` y `test:e2e`, con `CI=1` y el puerto 3100 libre. T-04 debe salir sin marcas.
2. `npm --prefix frontend run build:desktop` y `node frontend/e2e/i18n-export.mjs`. Si sale `SecurityFatalError`, repetir;
   no ejecutar `next upgrade`.
3. `npm --prefix frontend run smoke:prod`.
4. `npm --prefix frontend run tauri:build`, con las 16 puertas, `cargo`/NSIS y `seal:installer`. Comprobar
   `"arbol_limpio": true` en `release-manifest.json`.
5. MSIX 1.0.4.0 con `scripts/build_msix.py`.
6. Aceptación, en este orden:
   - en VM limpia, con `scripts/accept_msix_store.py`;
   - Moldex a mano sobre una base real;
   - las comprobaciones visuales del §5.3 del reconocimiento: rótulo «Demostración» de Molcy, comparador con dos corridas,
     MolChat instalado y su rollback, WebView2 (PDF, selector de archivos, vistas previas, escalado al 125 y 150 %).
7. Partner Center, y la oferta de fuente GPL de Open Babel adjunta al release.
8. Publicación: nunca empujar `codex/release-hygiene`. El repositorio público se actualiza replicando sobre `publico` en un
   worktree (restricción 8 de `AGENTS.md`).
