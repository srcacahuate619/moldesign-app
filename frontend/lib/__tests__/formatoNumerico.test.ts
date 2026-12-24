// =====================================================================
// Guardia: una magnitud ausente no puede tumbar una pestaña
// =====================================================================
//
// La pestaña Propiedades reventaba con `Cannot read properties of null
// (reading 'toFixed')` porque la guarda era `!== undefined` y el backend manda
// `null`. Cuatro llamadas en el mismo archivo lo hacían mal y siete lo hacían
// bien: no había ninguna prueba que distinguiera unas de otras.
//
// El caso que importa es `null`, y por eso va primero.

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

import {
  hayNumero,
  numeroOGuion,
  SIN_DATO,
  clavePluralDePoses,
  formatearAfinidad,
  formatearMmgbsa,
  formatearRmsd,
} from "../formatoNumerico";

describe("numeroOGuion", () => {
  it("devuelve el guion con null — el caso que rompía la pestaña", () => {
    expect(numeroOGuion(null, 2)).toBe(SIN_DATO);
  });

  it("devuelve el guion con undefined", () => {
    expect(numeroOGuion(undefined, 2)).toBe(SIN_DATO);
  });

  it("devuelve el guion con NaN e Infinity, que un cálculo fallido sí produce", () => {
    expect(numeroOGuion(Number.NaN, 2)).toBe(SIN_DATO);
    expect(numeroOGuion(Number.POSITIVE_INFINITY, 2)).toBe(SIN_DATO);
  });

  it("formatea un número normal con su sufijo", () => {
    expect(numeroOGuion(342.1234, 1, " g/mol")).toBe("342.1 g/mol");
  });

  it("el CERO es un valor, no una ausencia", () => {
    // Un `if (valor)` lo trataria como ausente y borraria un dato real.
    expect(numeroOGuion(0, 2)).toBe("0.00");
    expect(numeroOGuion(0, 0, " / 100")).toBe("0 / 100");
  });

  it("no acepta una cadena numérica: un JSON mal tipado no debe colarse", () => {
    expect(numeroOGuion("3.14" as unknown, 2)).toBe(SIN_DATO);
  });
});

describe("hayNumero", () => {
  it("distingue el cero de la ausencia", () => {
    expect(hayNumero(0)).toBe(true);
    expect(hayNumero(null)).toBe(false);
    expect(hayNumero(undefined)).toBe(false);
    expect(hayNumero(Number.NaN)).toBe(false);
  });
});

describe("formateadores de dominio (afinidad, RMSD, MM-GBSA)", () => {
  it("afinidad: dos decimales, signo ASCII y unidad opcional", () => {
    expect(formatearAfinidad(-7.1, " kcal/mol")).toBe("-7.10 kcal/mol");
    expect(formatearAfinidad(-6.57)).toBe("-6.57");
    expect(formatearAfinidad(1.236, " kcal/mol")).toBe("1.24 kcal/mol");
    expect(formatearAfinidad(-7.1, " kcal/mol")).not.toContain("−");
    expect(formatearAfinidad(null, " kcal/mol")).toBe(SIN_DATO);
    expect(formatearAfinidad(undefined)).toBe(SIN_DATO);
    expect(formatearAfinidad(Number.NaN)).toBe(SIN_DATO);
  });

  it("RMSD: dos decimales y unidad opcional", () => {
    expect(formatearRmsd(0.42, " Å")).toBe("0.42 Å");
    expect(formatearRmsd(7.3, " Å")).toBe("7.30 Å");
    expect(formatearRmsd(1.005)).toBe("1.00");
    expect(formatearRmsd(null, " Å")).toBe(SIN_DATO);
  });

  it("MM-GBSA: dos decimales y unidad opcional", () => {
    expect(formatearMmgbsa(-42.5, " kcal/mol")).toBe("-42.50 kcal/mol");
    expect(formatearMmgbsa(0, " kcal/mol")).toBe("0.00 kcal/mol");
    expect(formatearMmgbsa(Number.POSITIVE_INFINITY, " kcal/mol")).toBe(SIN_DATO);
  });
});

describe("la pestaña Propiedades no vuelve al patrón roto", () => {
  it("ningún `!== undefined` seguido de toFixed en ProParametersTab", () => {
    // `null !== undefined` es true, asi que esa guarda deja pasar el null y
    // `.toFixed()` explota. Es un test estatico a proposito: cubre las lineas
    // que alguien anada manana, no solo las que hoy se ejercitan.
    const archivo = path.join(
      __dirname, "..", "..", "components", "interfaces", "pro", "ProParametersTab.tsx",
    );
    const fuente = fs.readFileSync(archivo, "utf8");
    expect(fuente).not.toMatch(/!==\s*undefined[^\n]*\.toFixed\(/);
  });
});

describe("clavePluralDePoses (QA1-011)", () => {
  it("una sola pose va en singular; el resto, en plural", () => {
    expect(clavePluralDePoses(1)).toBe("pr_cfg_pose");
    for (const n of [0, 2, 3, 5, 9, 15, 20]) expect(clavePluralDePoses(n)).toBe("pr_cfg_poses");
  });

  it("el selector de modos la usa y las dos claves existen en español e inglés", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const modal = readFileSync(resolve(process.cwd(), "components/interfaces/pro/ProOptionsModal.tsx"), "utf8");
    expect(modal).toContain("t(clavePluralDePoses(n))");
    expect(modal).not.toContain('{n} {t("pr_cfg_poses")}');
    const dic = readFileSync(resolve(process.cwd(), "context/traducciones/pro.ts"), "utf8");
    expect(dic.match(/pr_cfg_pose: /g)).toHaveLength(2);
    expect(dic.match(/pr_cfg_poses: /g)).toHaveLength(2);
  });
});
