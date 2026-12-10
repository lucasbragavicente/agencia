import "server-only";

import { cidadeDoEndereco, guardarBusca, ligarAchado } from "@/lib/achados";
import { db } from "@/lib/db";
import { criarNegocio, registrarEvento, type Autor } from "@/lib/negocios";
import { buscarPorNome, buscarPorTipo, type Lugar, type Perto, type ResultadoRastro } from "@/lib/rastro";
import { temSiteProprio } from "@/lib/site";
import { normalizarNumero } from "@/lib/telefone";

/**
 * Uma busca do Rastro do começo ao fim: busca em todas as fontes, guarda em
 * Oportunidades e (com adicionar) põe na esteira sem duplicar. Usada pela API
 * (POST /api/v1/rastro) e pelo Piloto automático.
 */
export type PedidoGarimpo = {
  tipo?: string;
  nome?: string;
  cidade?: string;
  perto?: Perto;
  origem?: string;
  limite: number;
  adicionar: boolean;
  semSite: boolean;
  fontes?: ResultadoRastro["fontes"];
};

export type LugarGarimpado = Lugar & { negocioId: string | null; novo?: boolean };

export async function garimpar(d: PedidoGarimpo, autor: Autor, nomeAutor: string) {
  const cidade = d.cidade ?? `${d.perto!.raioKm} km de ${d.origem || "ponto no mapa"}`;
  let res: ResultadoRastro;
  if (d.nome) res = await buscarPorNome(d.nome, cidade, { fontes: d.fontes });
  else {
    const ja = await db.negocio.findMany({ where: { placeId: { not: null }, ...(d.perto ? {} : { cidade }) }, select: { placeId: true }, take: 20, orderBy: { criadoEm: "desc" } });
    res = await buscarPorTipo(d.tipo!, cidade, d.semSite && !d.perto ? Math.min(20, d.limite * 3) : d.limite, ja.map((x) => x.placeId!), { fontes: d.fontes, semSite: d.semSite, perto: d.perto });
  }
  // Tudo o que veio fica guardado em Oportunidades, como no painel.
  const memoria = res.lugares.length ? await guardarBusca({ termo: d.tipo ?? d.nome!, cidade, modo: d.perto ? "raio" : d.nome ? "nome" : "tipo", autor: nomeAutor, resultado: res }) : null;
  let lugares = res.lugares;
  if (d.semSite) lugares = lugares.filter((l) => !temSiteProprio(l.site));
  lugares = lugares.slice(0, d.limite);
  const saida: LugarGarimpado[] = [];
  for (const l of lugares) {
    if (!d.adicionar) {
      saida.push({ ...l, negocioId: (await db.negocio.findFirst({ where: { placeId: l.placeId ?? "-" }, select: { id: true } }))?.id ?? null });
      continue;
    }
    const cidadeDoLugar = d.perto ? (cidadeDoEndereco(l.endereco) ?? cidade) : cidade;
    const r = await criarNegocio({ nome: l.nome, telefone: l.telefone, whatsapp: normalizarNumero(l.telefone), cidade: cidadeDoLugar, categoria: l.categoria, endereco: l.endereco, site: l.site, nota: l.nota, avaliacoes: l.totalAvaliacoes, linkMaps: l.linkMaps, placeId: l.placeId, origem: "rastro" }, autor);
    if (r.novo) await registrarEvento({ negocioId: r.negocio.id, ...autor, tipo: "BUSCA", texto: `Achado no Maps buscando "${d.tipo ?? d.nome}" em ${cidade}` });
    await ligarAchado(l, cidadeDoLugar, r.negocio.id);
    saida.push({ ...l, negocioId: r.negocio.id, novo: r.novo });
  }
  return { lugares: saida, total: res.lugares.length, fontes: res.fontes, erros: res.erros, parcial: res.parcial, buscaId: memoria?.buscaId ?? null };
}
