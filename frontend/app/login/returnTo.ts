/** Destino que una entrada manual del usuario puede entregar al router. */
export function destinoTrasLogin(search: string): string {
  const destino = new URLSearchParams(search).get("returnTo");
  if (!destino?.startsWith("/") || destino.startsWith("//") || destino.includes("\\") ||
      Array.from(destino).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) {
    return "/evaluation";
  }
  return destino;
}
