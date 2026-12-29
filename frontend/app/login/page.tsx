"use client";

import { presentError } from "../../lib/frontendError";


import { useLanguage } from "@/context/LanguageContext";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import { useAuth } from "../../lib/auth";
import { LoginForm } from "./LoginForm";
import { destinoTrasLogin } from "./returnTo";

const IS_DESKTOP_BUILD = process.env.NEXT_PUBLIC_BUILD_TARGET === "desktop";
const CloudLogin = IS_DESKTOP_BUILD ? null : dynamic(() => import("./CloudLogin"), { ssr: false });

export default function LoginPage() {
  const [isDesktop, setIsDesktop] = useState<boolean | null>(IS_DESKTOP_BUILD ? true : null);

  useEffect(() => {
    if (IS_DESKTOP_BUILD) return;
    // Tauri v2 inyecta `window.__TAURI_INTERNALS__` (siempre); `window.__TAURI__`
    // solo con `app.withGlobalTauri: true` (default false). Sin esto, la app
    // de escritorio caía en CloudLogin (flujo web OAuth) en vez de DesktopLogin.
    setIsDesktop("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
  }, []);

  if (IS_DESKTOP_BUILD || isDesktop === true) {
    return <DesktopLogin />;
  }

  if (isDesktop === null) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />
      </div>
    );
  }

  return CloudLogin ? <CloudLogin /> : <DesktopLogin />;
}

function DesktopLogin() {
  const { t } = useLanguage();
  const router = useRouter();
  const { user, isGuest, login, register, continueAsGuest, isLoading } = useAuth();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Una sesión invitada SÍ puede abrir `/login` para crear su cuenta o cambiar a una personal.
    if (!isLoading && user && !isGuest) {
      router.replace(destinoTrasLogin(window.location.search));
    }
  }, [isLoading, user, isGuest, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email || !password) {
      setError(t("auto_32983b1d7ac2"));
      return;
    }

    if (mode === "register") {
      if (!username) {
        setError(t("auto_4b66d3c2fe33"));
        return;
      }
      if (password.length < 8) {
        setError(t("auto_0af4040d3c39"));
        return;
      }
      if (password !== confirmPassword) {
        setError(t("auto_ebb21b20058c"));
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === "login") {
        await login(email, password);
      } else {
        await register(email, username, password);
      }
      router.push(destinoTrasLogin(window.location.search));
    } catch (err) {
      const msg =
        err instanceof Error
          ? presentError(err, t)
          : typeof err === "string"
            ? err
            : t("pa_frontend_005");
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />
      </div>
    );
  }

  if (user && !isGuest) return null;

  const handleContinueWithoutAccount = async () => {
    setError(null);
    if (!user) {
      await continueAsGuest();
    }
    router.push(destinoTrasLogin(window.location.search));
  };

  return (
    <LoginForm
      mode={mode}
      setMode={setMode}
      email={email}
      setEmail={setEmail}
      username={username}
      setUsername={setUsername}
      password={password}
      setPassword={setPassword}
      confirmPassword={confirmPassword}
      setConfirmPassword={setConfirmPassword}
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      oauthEnabled={false}
      onContinueWithoutAccount={handleContinueWithoutAccount}
    />
  );
}
