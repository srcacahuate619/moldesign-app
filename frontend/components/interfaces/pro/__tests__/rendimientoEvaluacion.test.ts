import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  readFileSync(resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

describe("rendimiento de Evaluación: cámaras en refs, visores memoizados y SMILES con debounce", () => {
  const pro = read("components/interfaces/pro/ProEvaluation.tsx");
  const molstar = read("components/interfaces/pro/AdvancedMolstarViewer.tsx");
  const web3d = read("components/interfaces/pro/Web3DViewer.tsx");

  it("rotar la cámara escribe en refs y no dispara setState en ProEvaluation", () => {
    expect(pro).toContain("const molstarCamera = useRef<CamaraDelVisor | null>(null);");
    expect(pro).toContain("const web3dCamera = useRef<CamaraDelVisor | null>(null);");
    expect(pro).not.toContain("setMolstarCamera");
    expect(pro).not.toContain("setWeb3dCamera");
    expect(pro).toContain("const [initialExternalCamera, setInitialExternalCamera] = useState<CamaraDelVisor | null>(null);");
    expect(pro).toContain("const alCambiarCamaraMolstar = useCallback((cam: CamaraDelVisor) => {\n    molstarCamera.current = cam;\n  }, []);");
    expect(pro).toContain("const alCambiarCamaraWeb3d = useCallback((cam: CamaraDelVisor) => {\n    web3dCamera.current = cam;\n  }, []);");
    expect(pro).toContain("onCameraChange={alCambiarCamaraMolstar}");
    expect(pro).toContain("onCameraChange={alCambiarCamaraWeb3d}");
    expect(pro).toContain("externalCamera={initialExternalCamera}");
  });

  it("los dos visores 3D están envueltos en React.memo", () => {
    expect(molstar).toContain('import { memo, useEffect');
    expect(molstar).toContain("export default memo(AdvancedMolstarViewer);");
    expect(web3d).toContain('import { memo, useCallback');
    expect(web3d).toContain("export default memo(Web3DViewer);");
  });

  it("el input SMILES usa borrador local con debounce de 300 ms, flush al salir y antes de evaluar", () => {
    expect(pro).toContain("const SMILES_DEBOUNCE_MS = 300;");
    expect(pro).toContain("const [smilesDraft, setSmilesDraft] = useState(smiles);");
    expect(pro).toContain("value={smilesDraft}");
    expect(pro).toContain("onChange={(e) => cambiarSmilesDraft(e.target.value)}");
    expect(pro).toContain("onBlur={() => flushSmiles(smilesDraftRef.current)}");
    expect(pro).toContain("flushSmiles(borradorActual)");
    expect(pro).toContain("}, SMILES_DEBOUNCE_MS);");
    // Sincronización externa: cancela debounce y adopta la prop sin re-emitir el borrador viejo.
    expect(pro).toContain("cancelarDebounceSmiles();\n    smilesEnviadosRef.current = [];\n    smilesDraftRef.current = smiles;\n    setSmilesDraft(smiles);");
  });
});
