/** Roda uma vez quando o servidor sobe: liga o relógio do Piloto automático. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { iniciarRelogio } = await import("@/lib/piloto-relogio");
    iniciarRelogio();
  }
}
