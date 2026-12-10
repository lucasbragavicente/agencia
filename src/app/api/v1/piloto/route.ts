import { z } from "zod";

import { corpo, ok, rota } from "@/lib/api";
import { buscasDeHoje, combinacoes, filaDoPiloto, lerEstadoPiloto, lerPiloto, proximoCiclo, salvarPiloto } from "@/lib/piloto";

export const dynamic = "force-dynamic";

/** Configuração e situação do Piloto automático. */
export const GET = rota(async () => {
  const [config, estado, fila, buscasHoje] = await Promise.all([lerPiloto(), lerEstadoPiloto(), filaDoPiloto(), buscasDeHoje()]);
  return ok({ config, fila, buscasHoje, combinacoes: combinacoes(config).length, proximoCiclo: proximoCiclo(config, estado), ultimoCiclo: estado.ultimoCiclo, rodando: !!estado.rodandoDesde, historico: estado.historico.slice(0, 10) });
});

export const PUT = rota(async (req) => {
  const d = await corpo(
    req,
    z.object({
      ligado: z.boolean().optional(),
      nichos: z.array(z.string()).max(50).optional(),
      cidades: z.array(z.string()).max(50).optional(),
      semSite: z.boolean().optional(),
      porBusca: z.number().int().optional(),
      filaMinima: z.number().int().optional(),
      buscasPorDia: z.number().int().optional(),
      intervaloMin: z.number().int().optional(),
      avaliarPorCiclo: z.number().int().optional(),
      notaMinima: z.number().int().optional(),
      usarIa: z.boolean().optional(),
      abertura: z.string().max(1000).optional(),
      modeloPreviaId: z.string().max(60).optional(),
    }),
  );
  return ok({ config: await salvarPiloto(d) });
});
