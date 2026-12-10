import { z } from "zod";

import { autorDe, corpo, ErroApi, ok, rota } from "@/lib/api";
import { garimpar } from "@/lib/garimpar";
import { FONTES_RASTRO, RastroErro, type ResultadoRastro } from "@/lib/rastro";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = rota(async (req, quem) => {
  const d = await corpo(req, z.object({ tipo: z.string().trim().min(2).max(100).optional(), nome: z.string().trim().min(2).max(150).optional(), cidade: z.string().trim().min(2).max(150).optional(), perto: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), raioKm: z.number().min(1).max(100) }).optional(), origem: z.string().trim().max(80).optional(), limite: z.number().int().min(1).max(40).default(5), adicionar: z.boolean().default(false), semSite: z.boolean().default(false), fontes: z.array(z.enum(FONTES_RASTRO as [string, ...string[]])).max(4).optional() }));
  if (!d.tipo && !d.nome) throw new ErroApi(400, "parametros_invalidos", "Mande tipo (vários lugares) ou nome (um negócio).");
  if (d.perto && !d.tipo) throw new ErroApi(400, "parametros_invalidos", "Busca em raio (perto) é por tipo.");
  if (!d.perto && !d.cidade) throw new ErroApi(400, "parametros_invalidos", "Mande cidade, ou perto: { lat, lng, raioKm }.");
  if (!d.perto && d.limite > 20) throw new ErroApi(400, "parametros_invalidos", "Limite máximo é 20 (40 só em raio).");
  try {
    const r = await garimpar({ ...d, fontes: d.fontes as ResultadoRastro["fontes"] | undefined }, { ...autorDe(quem), agente: "RASTRO" }, quem.nome);
    return ok(r);
  } catch (e) {
    if (e instanceof RastroErro) throw new ErroApi(e.status, e.motivo, e.message);
    throw e;
  }
});
