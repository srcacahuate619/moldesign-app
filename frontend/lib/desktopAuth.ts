/** Credencial efímera del backend propio (por IPC de Tauri o modo invitado QA explícito). */
import { getApiUrl } from "./config";
import { fetchBackend } from "./backendFetch";
import { invoke, isDesktopRuntime } from "./tauri";

export interface DesktopLoginPayload {
  access_token: string;
  refresh_token: string;
  user_id: string;
  username: string;
  email: string;
  is_guest?: boolean;
}

export async function desktopLogin(): Promise<DesktopLoginPayload> {
  await getApiUrl();
  const headers: Record<string, string> = {
    "ngrok-skip-browser-warning": "true",
  };
  if (isDesktopRuntime()) {
    const launchToken = await invoke<string>("backend_launch_token");
    if (!launchToken) throw new Error("No se obtuvo el secreto del backend propio");
    headers["X-MolDesign-Launch"] = launchToken;
  }
  const response = await fetchBackend("/auth/desktop-login", {
    headers,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`desktop-login ${response.status}`);
  return response.json() as Promise<DesktopLoginPayload>;
}
