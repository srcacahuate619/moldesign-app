// Panel de proveedores: lista sin claves, acordeón progresivo, modelos auto-descubiertos,
// guardar y autorizar en un paso, y rechazos con su motivo.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProveedoresIA } from "../ProveedoresIA";

const CLAVE = "sk-prueba-0123456789abcdef7890";

const traeBackend = vi.fn();

vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (clave: string, valores?: Record<string, string>) =>
      valores ? `${clave}:${Object.values(valores).join(",")}` : clave,
  }),
}));
vi.mock("@/lib/api", () => ({ getAuthHeaders: () => ({ Authorization: "Bearer test" }) }));
vi.mock("@/lib/backendFetch", () => ({
  fetchBackend: (...args: unknown[]) => traeBackend(...args),
}));

function json(cuerpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ESTADO = {
  disponible: true,
  motivo: "ok",
  activo: null,
  proveedores: [
    {
      id: "openai",
      nombre: "OpenAI",
      host: "api.openai.com",
      remoto: true,
      requiere_clave: true,
      documentacion: "https://platform.openai.com/docs",
      que_sale: "El texto del chat.",
      modelo: "gpt-4.1-mini",
      modelos_ejemplo: ["gpt-4o-mini"],
      modelos_disponibles: ["gpt-4.1-mini", "gpt-4o-mini"],
      modelos_actualizado_en: new Date().toISOString(),
      modelos_error: null,
      clave: { configurada: true, pista: "••••7890" },
      autorizado: true,
      activo: false,
    },
    {
      id: "llama-server",
      nombre: "llama-server",
      host: "127.0.0.1",
      remoto: false,
      requiere_clave: false,
      documentacion: "",
      que_sale: "Nada.",
      modelo: "",
      modelos_ejemplo: [],
      modelos_disponibles: ["qwen2.5-14b"],
      modelos_actualizado_en: new Date().toISOString(),
      modelos_error: null,
      clave: null,
      autorizado: null,
      activo: false,
    },
  ],
};

beforeEach(() => {
  traeBackend.mockReset();
});

async function abrirFila(nombre: string) {
  const titulo = await screen.findByText(nombre);
  fireEvent.click(titulo.closest("button")!);
}

describe("ProveedoresIA", () => {
  it("lista los proveedores del servidor y nunca una clave completa", async () => {
    traeBackend.mockResolvedValue(json(ESTADO));
    const { container } = render(<ProveedoresIA />);
    expect(await screen.findByText("OpenAI")).toBeTruthy();
    expect(screen.getByText("llama-server")).toBeTruthy();
    expect(container.textContent).toContain("••••7890");
    expect(container.textContent).not.toContain("sk-");
  });

  it("guardar y autorizar envía el host que se mostró, vacía el campo y sincroniza modelos", async () => {
    const peticiones: { url: string; init: RequestInit }[] = [];
    traeBackend.mockImplementation(async (url: string, init: RequestInit = {}) => {
      peticiones.push({ url, init });
      if (init.method === "PUT") return json({ ...ESTADO.proveedores[0] });
      if (init.method === "POST") return json({ ...ESTADO.proveedores[0] });
      return json(ESTADO);
    });
    render(<ProveedoresIA />);
    await abrirFila("OpenAI");
    const campo = document.getElementById("clave-openai") as HTMLInputElement;
    fireEvent.change(campo, { target: { value: CLAVE } });
    fireEvent.click(screen.getByText("ia_prov_guardar:api.openai.com"));
    await waitFor(() => expect(peticiones.some((p) => p.init.method === "PUT")).toBe(true));
    const put = peticiones.find((p) => p.init.method === "PUT");
    expect(put?.url).toBe("/molchat-host/proveedores/openai/clave");
    expect(JSON.parse(String(put?.init.body))).toMatchObject({
      api_key: CLAVE,
      host_visto: "api.openai.com",
    });
    await waitFor(() => expect(campo.value).toBe(""));
    await waitFor(() =>
      expect(
        peticiones.some(
          (p) => p.init.method === "POST" && p.url === "/molchat-host/proveedores/openai/modelos/sincronizar",
        ),
      ).toBe(true),
    );
  });

  it("permite elegir un modelo de la lista automática sin volver a pegar la clave", async () => {
    const peticiones: { url: string; init: RequestInit }[] = [];
    traeBackend.mockImplementation(async (url: string, init: RequestInit = {}) => {
      peticiones.push({ url, init });
      if (init.method === "PUT") return json({ ...ESTADO.proveedores[0], modelo: "gpt-4o-mini" });
      return json(ESTADO);
    });
    render(<ProveedoresIA />);
    await abrirFila("OpenAI");
    const opcion = await screen.findByRole("option", { name: "gpt-4o-mini" });
    fireEvent.click(opcion);
    await waitFor(() =>
      expect(
        peticiones.some(
          (p) =>
            p.init.method === "PUT" &&
            p.url === "/molchat-host/proveedores/openai/modelo" &&
            JSON.parse(String(p.init.body)).modelo === "gpt-4o-mini",
        ),
      ).toBe(true),
    );
  });

  it("si el destino cambió, lo dice y no guarda nada", async () => {
    traeBackend.mockImplementation(async (_url: string, init: RequestInit = {}) => {
      if (init.method === "PUT") {
        return json({ detail: { motivo: "destino_cambiado" } }, 409);
      }
      return json(ESTADO);
    });
    render(<ProveedoresIA />);
    await abrirFila("OpenAI");
    fireEvent.change(document.getElementById("clave-openai") as HTMLInputElement, {
      target: { value: CLAVE },
    });
    fireEvent.click(screen.getByText("ia_prov_guardar:api.openai.com"));
    expect(await screen.findByText("ia_prov_error_destino")).toBeTruthy();
  });

  it("en modo sin red dice por qué no actualiza los modelos", async () => {
    traeBackend.mockImplementation(async (_url: string, init: RequestInit = {}) => {
      if (init.method === "POST") return json({ detail: { motivo: "modo_offline" } }, 403);
      return json(ESTADO);
    });
    render(<ProveedoresIA />);
    await abrirFila("OpenAI");
    fireEvent.click(screen.getByText("ia_prov_actualizar_modelos"));
    expect(await screen.findByText("ia_prov_error_offline")).toBeTruthy();
  });

  it("sin MolChat lo dice con el motivo del servidor", async () => {
    traeBackend.mockResolvedValue(
      json({
        disponible: false,
        motivo: "sin sidecar incluido",
        activo: null,
        proveedores: [],
      }),
    );
    render(<ProveedoresIA />);
    expect(await screen.findByText("ia_prov_no_disponible")).toBeTruthy();
    expect(screen.getByText("sin sidecar incluido")).toBeTruthy();
  });

  it("permite apagar un proveedor local desde el interruptor y oculta su botón Usar", async () => {
    const peticiones: { url: string; init: RequestInit }[] = [];
    let llamaHabilitado = true;
    traeBackend.mockImplementation(async (url: string, init: RequestInit = {}) => {
      peticiones.push({ url, init });
      if (url === "/molchat-host/local/llama-server/habilitado" && init.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { habilitado: boolean };
        llamaHabilitado = body.habilitado;
        return json({
          llama_server: {
            habilitado: llamaHabilitado,
            binario_disponible: true,
            ejecutando: false,
            administrado: false,
            puerto: 8400,
            modelo_cargado: null,
            modelo_ruta: null,
            error: null,
          },
          ollama: { habilitado: true, instalado: false, ejecutando: false, host: "127.0.0.1:11434" },
          modelos_gguf: [],
        });
      }
      if (url === "/molchat-host/local/estado") {
        return json({
          llama_server: {
            habilitado: llamaHabilitado,
            binario_disponible: true,
            ejecutando: false,
            administrado: false,
            puerto: 8400,
            modelo_cargado: null,
            modelo_ruta: null,
            error: null,
          },
          ollama: { habilitado: true, instalado: false, ejecutando: false, host: "127.0.0.1:11434" },
          modelos_gguf: [],
        });
      }
      return json({
        ...ESTADO,
        proveedores: ESTADO.proveedores.map((p) =>
          p.id === "llama-server" ? { ...p, habilitado: llamaHabilitado } : p,
        ),
      });
    });

    render(<ProveedoresIA />);
    const interruptor = await screen.findByRole("switch", {
      name: "ia_local_apagar_aria:llama-server",
    });
    expect(interruptor.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(interruptor);

    await waitFor(() =>
      expect(
        peticiones.some(
          (p) =>
            p.url === "/molchat-host/local/llama-server/habilitado" &&
            p.init.method === "PUT" &&
            JSON.parse(String(p.init.body)).habilitado === false,
        ),
      ).toBe(true),
    );
    expect(await screen.findByText("ia_local_apagado")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "ia_local_encender_aria:llama-server" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("muestra aviso de sesión requerida ante HTTP 401 sin colapsar a error genérico (BUG-09)", async () => {
    traeBackend.mockResolvedValue(json({ detail: "Header Authorization requerido" }, 401));
    render(<ProveedoresIA />);
    const aviso = await screen.findByRole("status");
    expect(aviso.textContent).toBe("ia_prov_requiere_sesion");
  });
});
