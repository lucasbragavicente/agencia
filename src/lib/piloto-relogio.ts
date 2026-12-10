import "server-only";

import { enviarProximoAprovado, lerEstadoPiloto, lerPiloto, proximoCiclo, resumo, rodarCiclo } from "@/lib/piloto";

/**
 * Relógio do Piloto automático: confere a cada minuto se está na hora do
 * próximo ciclo. Sobe junto com o servidor (src/instrumentation.ts), então
 * roda com npm run dev, npm start, npm run tudo e no PM2 da VPS.
 * A cada minuto também tenta enviar a próxima mensagem que você aprovou.
 * Na Vercel (sem servidor ligado) use um cron externo em POST /api/v1/piloto/ciclo.
 */
const g = globalThis as unknown as { __relogioPiloto?: ReturnType<typeof setInterval> };

async function tique() {
  try {
    const [cfg, estado] = await Promise.all([lerPiloto(), lerEstadoPiloto()]);
    if (!cfg.ligado) return;
    // Fila de aprovados: no máximo um por minuto; as travas decidem se já pode.
    const env = await enviarProximoAprovado().catch((e) => ({ enviada: false, mensagem: String(e) }));
    if (env.enviada) console.log("[piloto] mensagem aprovada enviada");
    const quando = proximoCiclo(cfg, estado);
    if (!quando || quando.getTime() > Date.now()) return;
    const r = await rodarCiclo("relogio");
    if (r.registro) console.log(`[piloto] ${resumo(r.registro)}${r.registro.avisos.length ? ` (${r.registro.avisos.join(" | ")})` : ""}`);
  } catch (e) {
    console.error("[piloto]", e instanceof Error ? e.message : e);
  }
}

export function iniciarRelogio() {
  if (g.__relogioPiloto || process.env.PILOTO_RELOGIO === "0" || process.env.VERCEL) return;
  g.__relogioPiloto = setInterval(tique, 60_000);
  g.__relogioPiloto.unref?.();
}
