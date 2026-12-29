"use client";

import { FrontendError, frontendMessage, frontendList, type FrontendText } from "./frontendError";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

type User = {
  user_id: string;
  username: string;
  email: string;
  is_guest?: boolean;
};

type AuthContextType = {
  user: User | null;
  token: string | null;
  refreshToken: string | null;
  isLoading: boolean;
  isGuest: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, username: string, password: string) => Promise<void>;
  loginWithOAuth: (provider: string, id_token: string) => Promise<void>;
  continueAsGuest: () => Promise<boolean>;
  logout: () => void;
};

const AuthContext = createContext<AuthContextType | null>(null);

import { fetchBackend } from "./backendFetch";
import { desktopLogin } from "./desktopAuth";
import { invitadoRecordado, recordarInvitado } from "./traspaso";

/**
 * Detecta si el frontend corre dentro del runtime Tauri (escritorio).
 * Tauri v2 inyecta `window.__TAURI_INTERNALS__` en el WebView de forma
 * automática; `window.__TAURI__` solo con `withGlobalTauri`. Usar la
 * detección por runtime evita depender de rebuilds o env vars al arrancar
 * con `npx tauri dev`.
 */
function isDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
}

/**
 * Extrae un mensaje de error legible del response HTTP.
 * FastAPI/Pydantic puede devolver `detail` como:
 *   - string:  "Ese nombre de usuario ya está en uso"  → se usa directo
 *   - list:    [{loc, msg}, ...] (errores de validación 422) → se unen los msg
 *   - dict/object: puede ser un objeto anidado → se serializa
 *   - ausente:  → "HTTP <status>"
 * Sin esto, `new Error(lista)` produce "[object Object]" en la UI.
 */
async function extractErrorDetail(res: Response): Promise<FrontendText> {
  const status = res.status;
  let data: any = {};
  try {
    data = await res.json();
  } catch {
    return `HTTP ${status}`;
  }
  const detail = data?.detail;
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }
  if (Array.isArray(detail)) {
    // Errores de validación Pydantic: [{"loc": [...], "msg": "..."}]
    const msgs = detail
      .map((d: any) => (d && typeof d.msg === "string" ? translateValidationMsg(d) : null))
      .filter((message: FrontendText | null): message is FrontendText => message !== null);
    if (msgs.length) return frontendList(msgs, "; ");
    return `HTTP ${status}`;
  }
  if (detail && typeof detail === "object") {
    // Objeto de error (ej. {"detail": {"message": "..."}})
    // El detalle viene del backend y su forma no está en ningún contrato: se
    // tipa como registro de valores desconocidos, que obliga a comprobar antes
    // de usar. `as any` dejaba pasar `msg.trim()` sobre cualquier cosa.
    const posible = detail as Record<string, unknown>;
    const msg = posible.message ?? posible.msg ?? posible.error;
    if (typeof msg === "string" && msg.trim()) return msg;
    try {
      return JSON.stringify(detail);
    } catch {
      return `HTTP ${status}`;
    }
  }
  return `HTTP ${status}`;
}

/** Traduce mensajes de validación Pydantic comunes a un español legible. */
export function translateValidationMsg(d: { msg?: string; type?: string; loc?: unknown[]; ctx?: { min_length?: number } }): FrontendText {
  const raw = d.msg || "";
  const field = Array.isArray(d.loc) ? String(d.loc[d.loc.length - 1] ?? "") : "";
  const fieldLabel = field === "password" ? frontendMessage("pg_auth_password") : field === "username" ? frontendMessage("pg_auth_username") : field;
  if (d.type === "string_too_short" && d.ctx?.min_length === 8) return frontendMessage("pg_auth_min_password", { field: fieldLabel });
  if (d.type === "string_too_short" && d.ctx?.min_length === 3) return frontendMessage("pg_auth_min_username", { field: fieldLabel });
  if ((d.type === "string_too_short" && d.ctx?.min_length === 1) || d.type === "missing") return frontendMessage("pg_auth_empty", { field: fieldLabel });
  // Sin un código estable se conserva el detalle externo, sin reconocer su prosa.
  return raw;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const _persist = useCallback((tok: string, refTok: string, u: User) => {
    setToken(tok);
    setRefreshToken(refTok);
    setUser(u);
    localStorage.setItem(
      "moldesign_auth",
      JSON.stringify({ token: tok, refreshToken: refTok, user: u })
    );
  }, []);

  const continueAsGuest = useCallback(async (): Promise<boolean> => {
    try {
      const data = await desktopLogin();
      if (!data?.access_token) return false;
      // Esta —y sólo esta— es la puerta por la que se entra como invitado.
      // Se recuerda aquí porque `_persist` sobrescribe `moldesign_auth` y
      // la identidad del invitado desaparecía justo en el acto que la
      // necesita: registrarse. No se deduce del email ni del nombre.
      recordarInvitado({
        user_id: data.user_id,
        username: data.username,
        email: data.email,
      });
      _persist(data.access_token, data.refresh_token, {
        user_id: data.user_id,
        username: data.username,
        email: data.email,
        is_guest: true,
      });
      return true;
    } catch (err) {
      if (isDesktopRuntime()) {
        console.warn("[Auth] Desktop auto-login falló:", err);
      }
      return false;
    }
  }, [_persist]);

  // Restore from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem("moldesign_auth");
    if (stored) {
      try {
        const data = JSON.parse(stored);
        setToken(data.token);
        setRefreshToken(data.refreshToken);
        setUser(data.user);
        setIsLoading(false);
      } catch {
        localStorage.removeItem("moldesign_auth");
        void continueAsGuest().finally(() => setIsLoading(false));
      }
    } else {
      // Arranca silenciosamente en sesión local invitada (en Tauri por IPC y en
      // navegador QA cuando el backend lo autoriza explícitamente). Si el backend
      // no habilita invitado (403), se ignora sin bloquear la aplicación.
      void continueAsGuest().finally(() => setIsLoading(false));
    }

    // Escuchar el evento de expiración desde api.ts
    const handleAuthExpired = () => {
      setToken(null);
      setRefreshToken(null);
      setUser(null);
      localStorage.removeItem("moldesign_auth");
    };
    const handleSessionChanged = () => {
      const stored = localStorage.getItem("moldesign_auth");
      if (!stored) return;
      const data = JSON.parse(stored);
      setToken(data.token);
      setRefreshToken(data.refreshToken);
      setUser(data.user);
    };
    window.addEventListener("auth_session_changed", handleSessionChanged);
    window.addEventListener('auth_expired', handleAuthExpired);
    return () => {
      window.removeEventListener('auth_expired', handleAuthExpired);
      window.removeEventListener("auth_session_changed", handleSessionChanged);
    };
  }, [continueAsGuest]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await fetchBackend("/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!res.ok) {
        throw new FrontendError(await extractErrorDetail(res));
      }
      const data = await res.json();
      _persist(data.access_token, data.refresh_token, {
        user_id: data.user_id,
        username: data.username,
        email: data.email,
      });
    },
    [_persist]
  );

  const register = useCallback(
    async (email: string, username: string, password: string) => {
      const res = await fetchBackend("/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, username, password }),
      });
      if (!res.ok) {
        throw new FrontendError(await extractErrorDetail(res));
      }
      const data = await res.json();
      _persist(data.access_token, data.refresh_token, {
        user_id: data.user_id,
        username: data.username,
        email: data.email,
      });
    },
    [_persist]
  );

  const loginWithOAuth = useCallback(
    async (provider: string, id_token: string) => {
      const res = await fetchBackend("/auth/oauth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, id_token }),
      });
      if (!res.ok) {
        if (res.status === 403) {
            throw new FrontendError(frontendMessage("pg_auth_signup_first"));
        }
        throw new FrontendError(await extractErrorDetail(res));
      }
      const data = await res.json();
      _persist(data.access_token, data.refresh_token, {
        user_id: data.user_id,
        username: data.username,
        email: data.email,
      });
    },
    [_persist]
  );

  const isGuest = Boolean(
    user && (user.is_guest === true || invitadoRecordado()?.user_id === user.user_id),
  );

  const logout = useCallback(() => {
    const wasGuest = isGuest;
    if (token) {
      const currentToken = token;
      const currentRefresh = refreshToken;
      void fetchBackend("/auth/logout", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${currentToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ refresh_token: currentRefresh }),
        })
        .catch(() => {});
    }
    setToken(null);
    setRefreshToken(null);
    setUser(null);
    localStorage.removeItem("moldesign_auth");
    // Al salir de una cuenta personal, volver silenciosamente a la sesión local invitada
    // para que el inicio de sesión nunca bloquee el uso de la aplicación.
    if (!wasGuest) {
      void continueAsGuest();
    }
  }, [token, refreshToken, isGuest, continueAsGuest]);

  const value = useMemo(
    () => ({
      user, token, refreshToken, isLoading, isGuest,
      login, register, loginWithOAuth, continueAsGuest, logout,
    }),
    [user, token, refreshToken, isLoading, isGuest, login, register, loginWithOAuth, continueAsGuest, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new FrontendError("useAuth must be used within AuthProvider");
  return ctx;
}
