import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { configOferta } from "@/lib/config";
import { EnvioBloqueado, enviarMensagem } from "@/lib/conversa";
import { db } from "@/lib/db";
import { garimpar } from "@/lib/garimpar";
import { lerAgente } from "@/lib/ia/config";
import { chamarIa, ErroIa, iaLigada } from "@/lib/ia/modelo";
import { checarTexto, limparTexto } from "@/lib/lista-negra";
import { registrarEvento, type Autor } from "@/lib/negocios";
import { ofertaParaIa, pesoDoSite } from "@/lib/oferta";
import { RastroErro } from "@/lib/rastro";
import { inicioDoDia } from "@/lib/regras";
import { temSiteProprio } from "@/lib/site";

/**
 * Piloto automático: a prospecção que roda sozinha, sem agente de fora.
 * Cada ciclo (a cada N minutos, pelo relógio do servidor, pelo botão ou pela API):
 *   1. Abastece: se a fila de aprovação está curta, faz UMA busca (próximo nicho × cidade)
 *      e põe na esteira, sem duplicar.
 *   2. Avalia: dá nota de 0 a 100 a cada lead novo (com a IA ligada, ou por regra simples).
 *   3. Escreve: para quem passou da nota mínima, deixa a PRIMEIRA mensagem em rascunho.
 * Nada é enviado: você aprova (ou edita, ou descarta) cada rascunho no painel.
 */

export const AUTOR_PILOTO: Autor = { agente: "PILOTO", agenteNome: "Piloto automático" };

export type ConfigPiloto = {
  ligado: boolean;
  nichos: string[];
  cidades: string[];
  /** Só traz quem não tem site próprio (Instagram/Linktree não contam como site). */
  semSite: boolean;
  /** Lugares por busca (1 a 20). */
  porBusca: number;
  /** Busca de novo quando sobram menos que isso esperando você (rascunhos + a avaliar). */
  filaMinima: number;
  /** Teto de buscas automáticas por dia. */
  buscasPorDia: number;
  /** A cada quantos minutos o ciclo roda. */
  intervaloMin: number;
  /** Quantos leads avalia e escreve por ciclo. */
  avaliarPorCiclo: number;
  /** Abaixo disso, só guarda a nota (não escreve rascunho). */
  notaMinima: number;
  /** Usa a IA de Conexões → IA para dar nota e escrever. Desligado (ou sem IA): regra simples + modelo abaixo. */
  usarIa: boolean;
  /** Primeira mensagem sem IA. Aceita {{nome}}, {{cidade}}, {{categoria}}. */
  abertura: string;
  /** Gera a prévia com este modelo para quem passou da nota ("" = não gera). */
  modeloPreviaId: string;
};

export const PILOTO_PADRAO: ConfigPiloto = {
  ligado: false,
  nichos: [],
  cidades: [],
  semSite: true,
  porBusca: 10,
  filaMinima: 10,
  buscasPorDia: 6,
  intervaloMin: 30,
  avaliarPorCiclo: 5,
  notaMinima: 50,
  usarIa: true,
  abertura: "Oi, tudo bem? Falo com o pessoal da {{nome}}? Vi vocês no Google aqui em {{cidade}} e tive uma ideia que pode ajudar. Posso te mandar rapidinho?",
  modeloPreviaId: "",
};

export type RegistroCiclo = {
  em: string;
  segundos: number;
  disparo: "relogio" | "painel" | "api";
  busca: string | null;
  achados: number;
  novos: number;
  avaliados: number;
  rascunhos: number;
  abaixo: number;
  avisos: string[];
};

export type EstadoPiloto = { cursor: number; ultimoCiclo: string | null; rodandoDesde: string | null; historico: RegistroCiclo[] };
const ESTADO_PADRAO: EstadoPiloto = { cursor: 0, ultimoCiclo: null, rodandoDesde: null, historico: [] };

async function lerJson<T extends object>(chave: string, padrao: T): Promise<T> {
  const v = (await db.config.findUnique({ where: { chave } }))?.valor;
  if (!v) return padrao;
  try {
    return { ...padrao, ...JSON.parse(v) };
  } catch {
    return padrao;
  }
}
const gravar = (chave: string, valor: unknown) => db.config.upsert({ where: { chave }, update: { valor: JSON.stringify(valor) }, create: { chave, valor: JSON.stringify(valor) } });

export const lerPiloto = () => lerJson("piloto", PILOTO_PADRAO);
export const lerEstadoPiloto = () => lerJson("pilotoEstado", ESTADO_PADRAO);

const entre = (n: unknown, min: number, max: number, padrao: number) => {
  const x = Math.round(Number(n));
  return Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : padrao;
};
const lista = (v: unknown) =>
  [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[\n,;]+/)).map((s) => String(s).trim()).filter((s) => s.length >= 2))].slice(0, 50).map((s) => s.slice(0, 100));

export async function salvarPiloto(c: Partial<ConfigPiloto>) {
  const a = { ...(await lerPiloto()), ...c };
  const novo: ConfigPiloto = {
    ligado: !!a.ligado,
    nichos: lista(a.nichos),
    cidades: lista(a.cidades),
    semSite: !!a.semSite,
    porBusca: entre(a.porBusca, 1, 20, PILOTO_PADRAO.porBusca),
    filaMinima: entre(a.filaMinima, 1, 200, PILOTO_PADRAO.filaMinima),
    buscasPorDia: entre(a.buscasPorDia, 0, 100, PILOTO_PADRAO.buscasPorDia),
    intervaloMin: entre(a.intervaloMin, 5, 1440, PILOTO_PADRAO.intervaloMin),
    avaliarPorCiclo: entre(a.avaliarPorCiclo, 1, 30, PILOTO_PADRAO.avaliarPorCiclo),
    notaMinima: entre(a.notaMinima, 0, 100, PILOTO_PADRAO.notaMinima),
    usarIa: !!a.usarIa,
    abertura: String(a.abertura ?? "").trim().slice(0, 1000) || PILOTO_PADRAO.abertura,
    modeloPreviaId: String(a.modeloPreviaId ?? "").trim(),
  };
  await gravar("piloto", novo);
  return novo;
}

/** Combinações nicho × cidade, na ordem em que o piloto varre. */
export function combinacoes(c: Pick<ConfigPiloto, "nichos" | "cidades">) {
  return c.cidades.flatMap((cidade) => c.nichos.map((nicho) => ({ nicho, cidade })));
}

/** Leads que o piloto ainda vai avaliar: têm WhatsApp, nunca receberam mensagem, sem rascunho e sem nota. */
const ELEGIVEL: Prisma.NegocioWhereInput = {
  etapa: { in: ["ENCONTRADO", "PREVIA_PRONTA"] },
  whatsapp: { not: null },
  semWhatsapp: false,
  conversaPausada: false,
  pontuacao: null,
  eventos: { none: { tipo: { in: ["MENSAGEM_ENVIADA", "RASCUNHO_IA", "APROVADO_PILOTO"] } } },
};

export async function filaDoPiloto() {
  const [rascunhos, aAvaliar] = await Promise.all([db.evento.count({ where: { tipo: "RASCUNHO_IA", agente: AUTOR_PILOTO.agente } }), db.negocio.count({ where: ELEGIVEL })]);
  return { rascunhos, aAvaliar, total: rascunhos + aAvaliar };
}

export const buscasDeHoje = () => db.busca.count({ where: { autor: AUTOR_PILOTO.agenteNome!, criadaEm: { gte: inicioDoDia() } } });

/** Quando o próximo ciclo do relógio deve rodar (null = desligado). */
export function proximoCiclo(c: ConfigPiloto, e: EstadoPiloto): Date | null {
  if (!c.ligado) return null;
  if (!e.ultimoCiclo) return new Date();
  return new Date(new Date(e.ultimoCiclo).getTime() + c.intervaloMin * 60_000);
}

// ------------------------------------------------------------ Nota

type Lead = { id: string; nome: string; cidade: string | null; categoria: string | null; endereco: string | null; site: string | null; instagram: string | null; nota: number | null; avaliacoes: number | null; observacoes: string | null };

/** Nota por regra simples (sem IA): o que pesa depende do que você vende. */
export function notaPorRegra(n: Pick<Lead, "site" | "nota" | "avaliacoes">, tipoOferta: Parameters<typeof pesoDoSite>[0]) {
  let p = 35;
  const motivos: string[] = [];
  const peso = pesoDoSite(tipoOferta);
  if (!temSiteProprio(n.site)) {
    const v = peso === "forte" ? 30 : peso === "medio" ? 12 : 0;
    p += v;
    if (v) motivos.push("sem site próprio");
  } else if (peso === "forte") {
    p -= 15;
    motivos.push("já tem site");
  }
  if ((n.nota ?? 0) >= 4.5) (p += 15), motivos.push(`nota ${n.nota}`);
  else if ((n.nota ?? 0) >= 4) p += 8;
  else if (n.nota !== null && n.nota < 3.5) (p -= 10), motivos.push(`nota baixa (${n.nota})`);
  if ((n.avaliacoes ?? 0) >= 50) (p += 15), motivos.push(`${n.avaliacoes} avaliações`);
  else if ((n.avaliacoes ?? 0) >= 15) p += 8;
  else if ((n.avaliacoes ?? 0) < 5) (p -= 5), motivos.push("pouco movimento no Google");
  return { nota: Math.max(0, Math.min(100, p)), motivo: motivos.join(", ") || "dados neutros" };
}

export function preencherAbertura(modelo: string, n: Pick<Lead, "nome" | "cidade" | "categoria">) {
  const v: Record<string, string> = { nome: n.nome, cidade: n.cidade?.split(",")[0]?.trim() || "na região", categoria: n.categoria?.toLowerCase() || "negócio" };
  return modelo.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => v[k] ?? "").replace(/\s+([,.?!])/g, "$1").trim();
}

function ficha(n: Lead) {
  return [
    `Negócio: ${n.nome}`,
    n.categoria && `Categoria: ${n.categoria}`,
    n.cidade && `Cidade: ${n.cidade}`,
    n.endereco && `Endereço: ${n.endereco}`,
    n.nota !== null ? `Nota no Google: ${n.nota} (${n.avaliacoes ?? 0} avaliações)` : "Sem nota no Google.",
    temSiteProprio(n.site) ? `Site: ${n.site}` : n.site ? `Não tem site próprio (só ${n.site}).` : "Não tem site próprio.",
    n.instagram && `Instagram: ${n.instagram}`,
    n.observacoes && `Observações: ${n.observacoes}`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function sistemaIa() {
  const [oferta, agente, itens, skill] = await Promise.all([
    configOferta(),
    lerAgente(),
    db.itemListaNegra.findMany({ where: { ativo: true } }),
    db.skill.findFirst({ where: { ativa: true, slug: { startsWith: "01" } }, select: { conteudo: true } }),
  ]);
  const proibidos = itens.filter((i) => i.tipo !== "REGRA" && i.tipo !== "REGEX").map((i) => `"${i.termo}"`);
  const regras = itens.filter((i) => i.tipo === "REGRA").map((i) => `- ${i.termo}`);
  return `Você trabalha para o dono de um sistema de prospecção. Para cada negócio achado no Google Maps você faz duas coisas:
1. Dá uma NOTA de 0 a 100: quanto vale abordar este negócio para vender o que o dono vende (100 = cliente ideal, precisa muito e tem como pagar).
2. Escreve a PRIMEIRA mensagem de WhatsApp para ele.

O QUE O DONO VENDE
${ofertaParaIa(oferta)}
${agente.instrucoes ? `INSTRUÇÕES DO DONO\n${agente.instrucoes.slice(0, 3000)}` : ""}

REGRAS DA PRIMEIRA MENSAGEM (obrigatórias)
- Como uma pessoa brasileira digita no celular: curta (no máximo 3 linhas), simpática, sem cara de robô, sem markdown, sem travessão, no máximo 1 emoji.
- Proibido vender no primeiro toque: sem link, sem preço, sem catálogo, sem pedir reunião.
- Termine com uma pergunta simples, fácil de responder (ex.: "posso te mandar rapidinho?").
- O que você viu de fora é indício, não prova: use "vi que...", "parece que...". Nunca invente fato, número ou promessa.
- Varie o texto de um negócio para outro.
${regras.join("\n")}
- Nunca use: ${proibidos.join(", ") || "(nada cadastrado)"}.

${skill ? `MANUAL DE PROSPECÇÃO FRIA (resumo)\n${skill.conteudo.replace(/^---[\s\S]*?---\s*/, "").slice(0, 6000)}\n` : ""}
FORMATO: só um JSON, nada antes ou depois:
{"nota":72,"motivo":"uma frase curta explicando a nota","mensagem":"texto que vai no WhatsApp"}`;
}

function lerResposta(t: string): { nota: number; motivo: string; mensagem: string } | null {
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const d = JSON.parse(m[0]) as { nota?: unknown; motivo?: unknown; mensagem?: unknown };
    const nota = Math.round(Number(d.nota));
    if (!Number.isFinite(nota) || typeof d.mensagem !== "string" || !d.mensagem.trim()) return null;
    return { nota: Math.max(0, Math.min(100, nota)), motivo: String(d.motivo ?? "").slice(0, 300), mensagem: d.mensagem.trim().slice(0, 1000) };
  } catch {
    return null;
  }
}

type Avaliacao = { nota: number; motivo: string; mensagem: string; tokens: number; porIa: boolean; aviso?: string };

async function avaliarComIa(n: Lead, sistema: string, regra: { nota: number; motivo: string }): Promise<Avaliacao> {
  let pedido = `${ficha(n)}\n\nNota pela regra simples (só referência): ${regra.nota} (${regra.motivo}).\n\nResponda só o JSON.`;
  let tokens = 0;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const r = await chamarIa({ sistema, mensagens: [{ papel: "usuario", texto: pedido }], maxTokens: 600, uso: { tipo: "piloto", negocioId: n.id } });
    tokens += r.tokensEntrada + r.tokensSaida;
    const d = lerResposta(r.texto);
    if (!d) {
      pedido += "\n\nSua resposta anterior não era o JSON combinado. Responda SÓ o JSON.";
      continue;
    }
    const lista = await checarTexto(d.mensagem);
    if (!lista.ok && tentativa < 2) {
      pedido += `\n\nA mensagem usou termos proibidos (${lista.violacoes.map((v) => `"${v.trecho}"${v.substituicao ? ` → use "${v.substituicao}"` : ""}`).join(", ")}). Reescreva sem eles.`;
      continue;
    }
    return { ...d, tokens, porIa: true, aviso: lista.ok ? undefined : `ainda tem termo da lista negra (${lista.violacoes.map((v) => `"${v.trecho}"`).join(", ")}): edite antes de enviar` };
  }
  throw new ErroIa("a IA não devolveu o formato combinado");
}

// ------------------------------------------------------------ Ciclo

const trava = globalThis as unknown as { __pilotoRodando?: boolean };

export type ResultadoCiclo = { rodou: boolean; mensagem: string; registro?: RegistroCiclo };

export async function rodarCiclo(disparo: RegistroCiclo["disparo"]): Promise<ResultadoCiclo> {
  if (trava.__pilotoRodando) return { rodou: false, mensagem: "O piloto já está rodando um ciclo." };
  const estado = await lerEstadoPiloto();
  // Outro processo (outra instância do servidor) rodando há menos de 20 min: não pisa.
  if (estado.rodandoDesde && Date.now() - new Date(estado.rodandoDesde).getTime() < 20 * 60_000) return { rodou: false, mensagem: "O piloto já está rodando um ciclo." };
  trava.__pilotoRodando = true;
  const inicio = Date.now();
  await gravar("pilotoEstado", { ...estado, rodandoDesde: new Date().toISOString() });
  const reg: RegistroCiclo = { em: new Date().toISOString(), segundos: 0, disparo, busca: null, achados: 0, novos: 0, avaliados: 0, rascunhos: 0, abaixo: 0, avisos: [] };
  let cursor = estado.cursor;
  try {
    const cfg = await lerPiloto();

    // 1. Abastecer a fila
    const combos = combinacoes(cfg);
    const fila = await filaDoPiloto();
    if (!combos.length) reg.avisos.push("Sem nicho ou cidade: o piloto não busca, só avalia o que já está na esteira.");
    else if (fila.total >= cfg.filaMinima) reg.avisos.push(`Fila cheia (${fila.total}): não precisou buscar.`);
    else if ((await buscasDeHoje()) >= cfg.buscasPorDia) reg.avisos.push(`Teto de ${cfg.buscasPorDia} buscas por dia atingido.`);
    else {
      const { nicho, cidade } = combos[cursor % combos.length]!;
      cursor = (cursor + 1) % combos.length;
      reg.busca = `${nicho} em ${cidade}`;
      try {
        const r = await garimpar({ tipo: nicho, cidade, limite: cfg.porBusca, adicionar: true, semSite: cfg.semSite }, { ...AUTOR_PILOTO, agente: "RASTRO" }, AUTOR_PILOTO.agenteNome!);
        reg.achados = r.lugares.length;
        reg.novos = r.lugares.filter((l) => l.novo).length;
        for (const [fonte, msg] of Object.entries(r.erros)) reg.avisos.push(`${fonte}: ${msg}`);
      } catch (e) {
        reg.avisos.push(`Busca falhou: ${e instanceof RastroErro || e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 2 e 3. Avaliar e escrever
    const leads = await db.negocio.findMany({
      where: ELEGIVEL,
      orderBy: { criadoEm: "asc" },
      take: cfg.avaliarPorCiclo,
      select: { id: true, nome: true, cidade: true, categoria: true, endereco: true, site: true, instagram: true, nota: true, avaliacoes: true, observacoes: true, _count: { select: { previas: true } } },
    });
    if (leads.length) {
      const oferta = await configOferta();
      const comIa = cfg.usarIa && !!(await iaLigada());
      if (cfg.usarIa && !comIa) reg.avisos.push("Nenhuma IA ligada em Conexões → IA: usei a regra simples e o modelo de abertura.");
      const sistema = comIa ? await sistemaIa() : "";
      let iaFalhou = false;
      for (const n of leads) {
        const regra = notaPorRegra(n, oferta.tipo);
        let a: Avaliacao | null = null;
        if (comIa && !iaFalhou) {
          try {
            a = await avaliarComIa(n, sistema, regra);
          } catch (e) {
            // Teto de gasto, chave errada, fora do ar: o resto do ciclo segue pela regra simples.
            iaFalhou = true;
            reg.avisos.push(`IA parou (${e instanceof Error ? e.message : String(e)}): segui pela regra simples.`);
          }
        }
        if (!a) {
          const limpo = await limparTexto(preencherAbertura(cfg.abertura, n));
          a = { ...regra, mensagem: limpo.texto, tokens: 0, porIa: false, aviso: limpo.ok ? undefined : `o modelo de abertura tem termo da lista negra (${limpo.violacoes.map((v) => `"${v.trecho}"`).join(", ")})` };
        }
        reg.avaliados++;
        await db.negocio.update({ where: { id: n.id }, data: { pontuacao: a.nota, pontuacaoMotivo: a.motivo || null } });
        if (a.nota < cfg.notaMinima) {
          reg.abaixo++;
          await registrarEvento({ negocioId: n.id, ...AUTOR_PILOTO, tipo: "NOTA", texto: `Piloto: nota ${a.nota} (${a.motivo}). Abaixo da mínima (${cfg.notaMinima}), sem rascunho.` });
          continue;
        }
        if (cfg.modeloPreviaId && n._count.previas === 0) {
          try {
            const { gerarPrevia } = await import("@/lib/previas");
            await gerarPrevia(n.id, cfg.modeloPreviaId, {}, AUTOR_PILOTO);
          } catch (e) {
            reg.avisos.push(`Prévia de ${n.nome} não saiu: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        await registrarEvento({
          negocioId: n.id,
          ...AUTOR_PILOTO,
          tipo: "RASCUNHO_IA",
          texto: a.mensagem,
          porIa: a.porIa,
          tokens: a.tokens || null,
          transcricao: `Primeira mensagem do Piloto · nota ${a.nota}${a.motivo ? `: ${a.motivo}` : ""}${a.aviso ? ` · Atenção: ${a.aviso}` : ""}`,
        });
        reg.rascunhos++;
      }
    }
    // Sem servidor ligado (cron externo): aproveita a chamada para soltar um aprovado.
    if (disparo === "api") {
      const env = await enviarProximoAprovado().catch((e) => ({ enviada: false, mensagem: String(e) }));
      if (env.enviada) reg.avisos.push("Enviou 1 mensagem aprovada da fila.");
    }
    return { rodou: true, mensagem: resumo(reg), registro: reg };
  } finally {
    reg.segundos = Math.round((Date.now() - inicio) / 1000);
    const atual = await lerEstadoPiloto();
    await gravar("pilotoEstado", { cursor, ultimoCiclo: new Date().toISOString(), rodandoDesde: null, historico: [reg, ...atual.historico].slice(0, 30) } satisfies EstadoPiloto);
    trava.__pilotoRodando = false;
  }
}

export function resumo(r: RegistroCiclo) {
  const partes = [r.busca ? `Buscou ${r.busca}: ${r.achados} achados, ${r.novos} novos` : "Sem busca", `${r.avaliados} avaliados`, `${r.rascunhos} rascunhos para aprovar`];
  if (r.abaixo) partes.push(`${r.abaixo} abaixo da nota`);
  return `${partes.join(" · ")}.`;
}


// ------------------------------------------------------------ Fila de aprovados

/** Rascunho aprovado por você para sair sozinho, um por vez, pelas travas. */
export const APROVADO = "APROVADO_PILOTO";

/** Bloqueios que só pedem espera (a mensagem continua na fila). Os outros devolvem o rascunho para você. */
const ESPERA = new Set(["espacamento", "fora_do_horario", "limite_diario", "pausado", "desconectado", "sem_provedor"]);

/**
 * Tenta enviar o aprovado mais antigo, como robô: passa por todas as travas
 * (intervalo entre primeiras mensagens, horário, limite do dia, pausa, modo teste,
 * lista negra). Chamado a cada minuto pelo relógio e no fim de cada ciclo.
 */
export async function enviarProximoAprovado(): Promise<{ enviada: boolean; mensagem: string }> {
  const a = await db.evento.findFirst({ where: { tipo: APROVADO }, orderBy: { criadoEm: "asc" } });
  if (!a) return { enviada: false, mensagem: "Nada aprovado na fila." };
  try {
    await enviarMensagem(a.negocioId, a.texto, { ...AUTOR_PILOTO, agenteNome: "Piloto automático (aprovado por você)" }, { porIa: a.porIa, tokens: a.tokens });
    await db.evento.delete({ where: { id: a.id } });
    return { enviada: true, mensagem: "Enviada." };
  } catch (e) {
    if (!(e instanceof EnvioBloqueado)) throw e;
    if (ESPERA.has(e.motivo)) return { enviada: false, mensagem: e.message };
    // Sem WhatsApp, descartado, conversa parada, lista negra, modo teste: volta a rascunho com o motivo.
    await db.evento.update({ where: { id: a.id }, data: { tipo: "RASCUNHO_IA", transcricao: `Não saiu da fila: ${e.message}` } });
    return { enviada: false, mensagem: e.message };
  }
}
