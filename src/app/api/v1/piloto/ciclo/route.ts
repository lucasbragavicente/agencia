import { ok, rota } from "@/lib/api";
import { rodarCiclo } from "@/lib/piloto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Roda um ciclo agora (cron externo, n8n, agente). Mesmo desligado: só não roda sozinho. */
export const POST = rota(async () => {
  const r = await rodarCiclo("api");
  return ok({ rodou: r.rodou, mensagem: r.mensagem, ciclo: r.registro ?? null });
});
