import { describe, expect, it } from "vitest";
import {
  acortarRutaVisible,
  anonimizarRutaUsuario,
  restaurarPrefijoUsuario,
} from "../rutaVisible";

describe("rutaVisible", () => {
  it("sustituye el usuario del SO por «user» en rutas Linux, macOS y Windows", () => {
    expect(anonimizarRutaUsuario("/home/alice/proyectos/molcy/blender/blender")).toBe(
      "/home/user/proyectos/molcy/blender/blender",
    );
    expect(anonimizarRutaUsuario("/Users/alice/Documents/MolDesign")).toBe(
      "/Users/user/Documents/MolDesign",
    );
    expect(anonimizarRutaUsuario("C:\\Users\\Alice\\MolDesign\\blender.exe")).toBe(
      "C:\\Users\\user\\MolDesign\\blender.exe",
    );
    expect(anonimizarRutaUsuario("C:/Users/yo/Downloads/blender-x/blender.exe")).toBe(
      "C:/Users/user/Downloads/blender-x/blender.exe",
    );
  });

  it("no altera rutas fuera del directorio de usuario", () => {
    expect(anonimizarRutaUsuario("E:/blender.exe")).toBe("E:/blender.exe");
    expect(anonimizarRutaUsuario("/opt/blender/blender")).toBe("/opt/blender/blender");
    expect(anonimizarRutaUsuario("/tmp/moldesign/data")).toBe("/tmp/moldesign/data");
  });

  it("acorta rutas largas en el centro con elipsis sin cortar nombres de archivo", () => {
    expect(acortarRutaVisible("E:/blender.exe")).toBe("E:/blender.exe");
    expect(
      acortarRutaVisible("/home/alice/proyectos/molcy-igpu-01/blender/blender"),
    ).toBe("/home/user/…/blender/blender");
    expect(
      acortarRutaVisible("/home/alice/proyectos/molcy-igpu-01/perfil/extensions"),
    ).toBe("/home/user/…/perfil/extensions");
  });

  it("restaura el prefijo real del usuario cuando el input mantiene /home/user/", () => {
    const real = "/home/alice/proyectos/molcy-igpu-01/blender/blender";
    expect(
      restaurarPrefijoUsuario("/home/user/proyectos/molcy-igpu-01/blender/blender", [real]),
    ).toBe(real);
    expect(restaurarPrefijoUsuario("/opt/blender/blender", [real])).toBe(
      "/opt/blender/blender",
    );
  });
});
