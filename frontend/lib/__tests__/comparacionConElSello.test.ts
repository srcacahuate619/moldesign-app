import { describe, expect, it } from "vitest";
import { comparacionConElSello, type CampoDelSello, type ParametrosDeCorrida } from "../seccionCatalogo";
import { verificacionDePrueba as sello } from "./fixtures/verificacionReceptor";

const completa: ParametrosDeCorrida = {
  receptor_sha256: sello.receptor_sha256,
  docking_protocol: { exhaustiveness: 8, num_poses: 9, seed: 42 },
};
const conCampo = (campo: CampoDelSello, valor: unknown): ParametrosDeCorrida => campo === "receptor"
  ? { ...completa, receptor_sha256: valor }
  : { ...completa, docking_protocol: { ...completa.docking_protocol, [campo]: valor } };

describe("comparación con el sello: mismos campos y orden que el dossier", () => {
  it.each([
    ["receptor", sello.receptor_sha256, "otro"], ["exhaustiveness", 8, 32], ["num_poses", 9, 10], ["seed", 42, 43],
  ] as Array<[CampoDelSello, unknown, unknown]>)("%s distingue igual, distinto y sin declarar", (campo, igual, distinto) => {
    expect(comparacionConElSello(conCampo(campo, igual), sello)).toEqual({ difiere: [], sinDeclarar: [] });
    expect(comparacionConElSello(conCampo(campo, distinto), sello)).toEqual({ difiere: [campo], sinDeclarar: [] });
    for (const ausencia of [undefined, null]) {
      expect(comparacionConElSello(conCampo(campo, ausencia), sello)).toEqual({ difiere: [], sinDeclarar: [campo] });
    }
  });
  it.each([undefined, null])("sin corrida (%j) no compara", corrida => {
    expect(comparacionConElSello(corrida, sello)).toEqual({ difiere: [], sinDeclarar: [] });
  });
  it("una corrida vacía declara la ausencia de los cuatro campos en orden", () => {
    expect(comparacionConElSello({}, sello)).toEqual({ difiere: [], sinDeclarar: ["receptor", "exhaustiveness", "num_poses", "seed"] });
  });
  it.each([
    [sello.receptor_sha256, "otro"], ["otro", sello.receptor_sha256],
  ])("cualquiera de los hashes contradictorios invalida la comparación", (raiz, procedencia) => {
    expect(comparacionConElSello({ ...completa, receptor_sha256: raiz, docking_protocol: { ...completa.docking_protocol, execution_provenance: { receptor_sha256: procedencia } } }, sello)).toEqual({ difiere: ["receptor"], sinDeclarar: [] });
  });
  it("lee el hash de procedencia y la semilla alternativa sin inventar campos", () => {
    expect(comparacionConElSello({ receptor_sha256: null, vina_random_seed: 42, docking_protocol: { exhaustiveness: 8, num_poses: 9, seed: null, execution_provenance: { receptor_sha256: sello.receptor_sha256 } } }, sello)).toEqual({ difiere: [], sinDeclarar: [] });
    expect(comparacionConElSello({ ...completa, vina_random_seed: 43 }, sello)).toEqual({ difiere: ["seed"], sinDeclarar: [] });
  });
  it("conserva a la vez diferencias y ausencias, con orden estable", () => {
    expect(comparacionConElSello({ receptor_sha256: "otro", docking_protocol: { num_poses: 10 } }, sello)).toEqual({ difiere: ["receptor", "num_poses"], sinDeclarar: ["exhaustiveness", "seed"] });
  });
  it("acepta el hash LF canónico (Linux) y receptor_sha256_validos sin falsos avisos", () => {
    const hashLf = "0e7380d47d1dfdb0d10ca7dbf086725a29f35e856425a4a0177f5ab513e1b1ae";
    const selloConLf = { ...sello, receptor_sha256_lf: hashLf, receptor_sha256_validos: [sello.receptor_sha256, hashLf] };
    expect(comparacionConElSello({ ...completa, receptor_sha256: hashLf }, selloConLf)).toEqual({ difiere: [], sinDeclarar: [] });
    expect(comparacionConElSello({ ...completa, receptor_sha256: sello.receptor_sha256 }, selloConLf)).toEqual({ difiere: [], sinDeclarar: [] });
    expect(comparacionConElSello({ ...completa, receptor_sha256: "f".repeat(64) }, selloConLf)).toEqual({ difiere: ["receptor"], sinDeclarar: [] });
  });
  it("normaliza el prefijo sha256: de Batch para paridad exacta entre UI y PDF (BUG-05b)", () => {
    const hashLf = "0e7380d47d1dfdb0d10ca7dbf086725a29f35e856425a4a0177f5ab513e1b1ae";
    const sello8t69 = {
      ...sello,
      receptor_sha256: "8fc027cae876631f30518b27823ce175e844bbe9e7bc10554653a7766e21468d",
      receptor_sha256_lf: hashLf,
      receptor_sha256_validos: ["8fc027cae876631f30518b27823ce175e844bbe9e7bc10554653a7766e21468d", hashLf],
    };
    // Exacto al payload de evidencia de Batch (`prepared_sha256` viaja con prefijo `sha256:`)
    expect(
      comparacionConElSello(
        { receptor_sha256: `sha256:${hashLf}`, docking_protocol: { exhaustiveness: 8, num_poses: 9, seed: 42 } },
        sello8t69,
      ),
    ).toEqual({ difiere: [], sinDeclarar: [] });
    // Paridad exacta con test_cohort_dossier_pdf_calidad.py (exh=2, poses=3, seed=42 -> NO debe añadir "receptor")
    expect(
      comparacionConElSello(
        { receptor_sha256: `sha256:${hashLf}`, docking_protocol: { exhaustiveness: 2, num_poses: 3, seed: 42 } },
        sello8t69,
      ),
    ).toEqual({ difiere: ["exhaustiveness", "num_poses"], sinDeclarar: [] });
  });
});
