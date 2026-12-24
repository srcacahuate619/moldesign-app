import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const sourcePath = resolve(process.cwd(), "components/interfaces/pro/ProEvaluation.tsx");
const source = readFileSync(sourcePath, "utf8");
const configurationCss = readFileSync(
  resolve(process.cwd(), "components/evaluation/ConfigurationPresentation.module.css"),
  "utf8",
);

describe("layout de los controles estructurales de Evaluación", () => {
  it("mantiene receptor y SMILES simétricos y extiende el sistema a las dos columnas", () => {
    expect(source).toContain("h-14 w-full border border-zinc-800");
    // El sistema completo (ConfigurationSystem) va dentro de la rejilla de dos columnas,
    // después del receptor, y su CSS lo extiende a todas las columnas.
    const receptorIndex = source.indexOf("h-14 w-full border border-zinc-800");
    const systemIndex = source.indexOf("{!reviewingResult && systemPanel}");
    expect(receptorIndex).toBeGreaterThan(-1);
    expect(systemIndex).toBeGreaterThan(receptorIndex);
    // El selector «Receptor elegido» va directamente bajo el visor 3D (simétrico al SMILES),
    // y las etiquetas de catálogo, sitio y pose quedan debajo de él.
    const insigniaIndex = source.indexOf("<InsigniaDelCatalogo");
    expect(insigniaIndex).toBeGreaterThan(receptorIndex);
    expect(configurationCss).toMatch(/\.system\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  });
  it("no monta Molstar ni Web3D cuando WebGL no esta disponible", () => {
    // Sin WebGL la primera rama es el visor de lienzo 2D; ningún motor 3D va antes.
    // Antes esa rama era sólo un aviso: se podía evaluar, pero no mirar la pose.
    const gateIndex = source.indexOf('webglDisponible === false ?');
    const fallbackIndex = source.indexOf('<VisorSinWebGL', gateIndex);
    const molstarIndex = source.indexOf('<AdvancedMolstarViewer', gateIndex);
    const web3dIndex = source.indexOf('<Web3DViewer', gateIndex);

    expect(source).toContain('setWebglDisponible(comprobarWebGL().disponible)');
    expect(gateIndex).toBeGreaterThan(-1);
    expect(fallbackIndex).toBeGreaterThan(gateIndex);
    expect(molstarIndex).toBeGreaterThan(fallbackIndex);
    expect(web3dIndex).toBeGreaterThan(molstarIndex);
    expect(source.slice(gateIndex, molstarIndex)).toContain('motivo="sin-webgl"');
  });

  it("el visor de respaldo no depende de descargar otro trozo de la aplicación", () => {
    // Es a lo que se cae cuando lo demás falla: si fuera `dynamic(...)`, un fallo
    // al cargar ese trozo dejaría la columna vacía justo cuando hace falta.
    expect(source).toContain('import VisorSinWebGL from "./VisorSinWebGL";');
    expect(source).not.toMatch(/VisorSinWebGL\s*=\s*dynamic/);
  });

  it("cada motor 3D va dentro de su frontera, y un fallo abre el siguiente visor", () => {
    for (const motor of ["molstar", "web3d"]) {
      expect(source).toContain(`<FronteraDelVisor key="${motor}" onFallo={() => alFallarElVisor("${motor}")}>`);
    }
    // Los avisos de indisponibilidad usan callbacks estables (React.memo de los visores).
    expect(source).toContain('const noDisponibleMolstar = useCallback(() => alFallarElVisor("molstar"), [alFallarElVisor]);');
    expect(source).toContain('const noDisponibleWeb3d = useCallback(() => alFallarElVisor("web3d"), [alFallarElVisor]);');
    expect(source).toContain("onNoDisponible={noDisponibleMolstar}");
    expect(source).toContain("onNoDisponible={noDisponibleWeb3d}");
    // Antes de elegir sustituto se vuelve a medir el equipo: lo memorizado al
    // abrir la pestaña puede no valer si el proceso de GPU se ha caído.
    const fallo = source.slice(source.indexOf("const alFallarElVisor"), source.indexOf("const reintentarVisor3D"));
    expect(fallo.indexOf("reiniciarComprobacionWebGL()")).toBeGreaterThan(-1);
    expect(fallo.indexOf("reiniciarComprobacionWebGL()")).toBeLessThan(fallo.indexOf("siguienteVisor("));
  });

  it("mantiene «Configuración y comprobación previa» plegado por defecto hasta que el usuario hace clic", () => {
    expect(source).toContain("const [configurationOpen, setConfigurationOpen] = useState(false);");
    expect(source).toContain('open={configurationOpen}');
    expect(source).not.toContain('open={!reviewingResult || configurationOpen}');
    expect(source).toContain('onToggle={event => setConfigurationOpen(event.currentTarget.open)}');
  });

  it("sin resultados, la comprobación previa y la duración van en el estado vacío y no en el desplegable", () => {
    // Decisión del propietario, 2026-12-10: tres columnas dentro de «Sin resultados todavía».
    expect(source).toContain("const preparacionEnEstadoVacio = showResults && !showProcessing && !failed && realResult === null && !silentResultLoss && !resultRecovery;");
    expect(source).toContain("{panelDeConfiguracion && <details ref={configurationRef}");
    expect(source).toContain("{canRunEvaluation && <ConfigurationPresentation>{contenidoDePreparacion(true)}</ConfigurationPresentation>}");
    expect(source).toContain("{contenidoDePreparacion(false)}");
    // Nunca en los dos sitios a la vez: el panel sólo existe cuando el estado vacío no está.
    expect(source).toMatch(/const panelDeConfiguracion = !preparacionEnEstadoVacio/);
    expect(configurationCss).toMatch(/\.columns\.emptyColumns,\.columns\.emptyColumns:has\(\[data-preflight-empty\]\) \{ grid-template-columns: minmax\(0,1\.1fr\) minmax\(0,\.8fr\) minmax\(0,1\.3fr\)/);
  });
});
