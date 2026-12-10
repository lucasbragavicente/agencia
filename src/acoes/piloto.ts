"use server";

import { revalidatePath } from "next/cache";

import type { Resultado } from "@/components/cliente";
import { EnvioBloqueado, enviarMensagem } from "@/lib/conversa";
import { db } from "@/lib/db";
import { moverEtapa } from "@/lib/negocios";
import { APROVADO, lerPiloto, rodarCiclo, salvarPiloto } from "@/lib/piloto";
import { exigirUsuario } from "@/lib/sessao";

const eu = async () => {
  const u = await exigirUsuario();
  return { agente: "VOCE", agenteNome: u.nome };
};
const pronto = (mensagem?: string): Resultado => {
  revalidatePath("/piloto");
  return { ok: true, mensagem };
};

export async function ligarPiloto(ligado: boolean) {
  await exigirUsuario();
  await salvarPiloto({ ligado });
  revalidatePath("/piloto");
}

export async function salvarConfigPiloto(_: Resultado, f: FormData): Promise<Resultado> {
  await exigirUsuario();
  const n = (k: string) => Number(String(f.get(k) ?? "").replace(",", "."));
  const atual = await lerPiloto();
  await salvarPiloto({
    ligado: atual.ligado,
    nichos: String(f.get("nichos") ?? "").split(/[\n,;]+/),
    cidades: String(f.get("cidades") ?? "").split(/\n+/),
    semSite: f.get("semSite") === "1",
    porBusca: n("porBusca"),
    filaMinima: n("filaMinima"),
    buscasPorDia: n("buscasPorDia"),
    intervaloMin: n("intervaloMin"),
    avaliarPorCiclo: n("avaliarPorCiclo"),
    notaMinima: n("notaMinima"),
    usarIa: f.get("usarIa") === "1",
    abertura: String(f.get("abertura") ?? ""),
    modeloPreviaId: String(f.get("modeloPreviaId") ?? ""),
  });
  return pronto("Salvo.");
}

export async function rodarPilotoAgora(): Promise<Resultado> {
  await exigirUsuario();
  const r = await rodarCiclo("painel");
  revalidatePath("/piloto");
  return { ok: r.rodou, mensagem: r.mensagem };
}

async function rascunho(id: string) {
  const r = await db.evento.findUnique({ where: { id } });
  return r && (r.tipo === "RASCUNHO_IA" || r.tipo === APROVADO) ? r : null;
}

/**
 * O que fazer com a primeira mensagem que o piloto escreveu:
 *   fila      → sai sozinha, uma por vez, pelas travas (intervalo, horário, limite)
 *   agora     → você envia já (como no painel: ignora intervalo e limite, nunca a lista negra)
 *   descartar → apaga o rascunho; o lead fica na esteira
 *   fora      → apaga e descarta o lead (fora do perfil)
 *   voltar    → tira da fila de aprovados e volta a rascunho
 * A ação vem do botão apertado (name="acao").
 */
export async function decidirPiloto(id: string, _: Resultado, f: FormData): Promise<Resultado> {
  const autor = await eu();
  const acao = String(f.get("acao") ?? "fila");
  const r = await rascunho(id);
  if (!r) return { ok: false, mensagem: "Esse rascunho não existe mais." };
  const texto = String(f.get("texto") ?? r.texto).trim().slice(0, 4000) || r.texto;
  const porIa = r.porIa && texto === r.texto;
  if (acao === "descartar") {
    await db.evento.delete({ where: { id } });
    return pronto();
  }
  if (acao === "fora") {
    await db.evento.delete({ where: { id } });
    await moverEtapa(r.negocioId, "DESCARTADO", autor, { motivo: "fora_do_perfil" });
    return pronto();
  }
  if (acao === "voltar") {
    await db.evento.update({ where: { id }, data: { tipo: "RASCUNHO_IA" } });
    return pronto();
  }
  if (acao === "fila") {
    await db.evento.update({ where: { id }, data: { tipo: APROVADO, texto, porIa, criadoEm: new Date() } });
    return pronto("Na fila: sai sozinha quando as travas deixarem.");
  }
  if (acao !== "agora") return { ok: false, mensagem: "Ação desconhecida." };
  try {
    await enviarMensagem(r.negocioId, texto, { ...autor, agenteNome: `${autor.agenteNome} (Piloto automático)` }, { manual: true, porIa, tokens: r.tokens });
    await db.evento.delete({ where: { id } });
    return pronto("Enviada.");
  } catch (e) {
    return { ok: false, mensagem: e instanceof EnvioBloqueado || e instanceof Error ? e.message : String(e) };
  }
}

/** Aprova de uma vez todos os rascunhos do piloto que estão na tela (sem edição). */
export async function aprovarTodosPiloto(ids: string[]): Promise<Resultado> {
  await exigirUsuario();
  const r = await db.evento.updateMany({ where: { id: { in: ids.slice(0, 200) }, tipo: "RASCUNHO_IA", agente: "PILOTO" }, data: { tipo: APROVADO } });
  return pronto(`${r.count} na fila. Saem um por vez, pelas travas.`);
}
