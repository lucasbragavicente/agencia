import Link from "next/link";

import { aprovarTodosPiloto, decidirPiloto, ligarPiloto, rodarPilotoAgora, salvarConfigPiloto } from "@/acoes/piloto";
import { Copiar, Enviar, Form } from "@/components/cliente";
import { Interruptor } from "@/components/interruptor";
import { Aviso, Caixa, Cabecalho, Campo, Numero, Vazio, dataHora, quando } from "@/components/ui";
import { configGeral, resumoIntegracoes } from "@/lib/config";
import { db } from "@/lib/db";
import { iaLigada } from "@/lib/ia/modelo";
import { APROVADO, AUTOR_PILOTO, buscasDeHoje, combinacoes, filaDoPiloto, lerEstadoPiloto, lerPiloto, proximoCiclo, resumo } from "@/lib/piloto";
import { fontesLigadas } from "@/lib/rastro";
import { classificarSite } from "@/lib/site";

export const metadata = { title: "Piloto automático" };

function corDaNota(n: number | null) {
  if (n === null) return "";
  return n >= 75 ? "selo-ok" : n >= 50 ? "selo-info" : "selo-alerta";
}

export default async function PaginaPiloto() {
  const [cfg, estado, fila, buscasHoje, ia, conexoes, fontes, modelos, geral, rascunhos, aprovados] = await Promise.all([
    lerPiloto(),
    lerEstadoPiloto(),
    filaDoPiloto(),
    buscasDeHoje(),
    iaLigada(),
    resumoIntegracoes(),
    fontesLigadas(),
    db.modelo.findMany({ where: { ativo: true }, select: { id: true, nome: true }, orderBy: { nome: "asc" } }),
    configGeral(),
    db.evento.findMany({
      where: { tipo: "RASCUNHO_IA", agente: AUTOR_PILOTO.agente },
      orderBy: { criadoEm: "asc" },
      take: 60,
      include: { negocio: { select: { id: true, nome: true, cidade: true, categoria: true, site: true, linkMaps: true, nota: true, avaliacoes: true, pontuacao: true, pontuacaoMotivo: true, whatsapp: true } } },
    }),
    db.evento.findMany({ where: { tipo: APROVADO }, orderBy: { criadoEm: "asc" }, take: 60, include: { negocio: { select: { id: true, nome: true, cidade: true } } } }),
  ]);
  // Mais quentes primeiro.
  rascunhos.sort((a, b) => (b.negocio.pontuacao ?? 0) - (a.negocio.pontuacao ?? 0));
  const combos = combinacoes(cfg);
  const proximo = proximoCiclo(cfg, estado);
  const ultimo = estado.historico[0];
  const base = (geral.appUrl || "https://SEU-ENDERECO").replace(/\/+$/, "");
  const curl = `curl -X POST ${base}/api/v1/piloto/ciclo -H "Authorization: Bearer gar_SUA_CHAVE"`;

  return (
    <>
      <Cabecalho
        titulo="Piloto automático"
        sub="Busca sozinho, dá nota a cada lead e deixa a primeira mensagem em rascunho. Nada sai sem você aprovar: aprovado vai para a fila e sai um por vez, pelas travas."
        acoes={
          <>
            <span className="flex items-center gap-2 text-[14px] font-medium">
              <Interruptor ligado={cfg.ligado} acao={ligarPiloto.bind(null, !cfg.ligado)} rotulo={cfg.ligado ? "Desligar o piloto" : "Ligar o piloto"} />
              {cfg.ligado ? "Ligado" : "Desligado"}
            </span>
            <Form acao={rodarPilotoAgora}>
              <Enviar className="btn btn-linha btn-sm" pendente="Rodando… (até 3 min)">
                Rodar um ciclo agora
              </Enviar>
            </Form>
          </>
        }
      />

      <div className="mb-6 flex flex-col gap-2">
        {!combos.length && <Aviso tipo="alerta">Escreva pelo menos um nicho e uma cidade lá embaixo para o piloto buscar sozinho.</Aviso>}
        {!fontes.length && <Aviso tipo="alerta">Nenhuma fonte de busca ligada. Ligue o Rastro, Google Places, Serper ou OpenStreetMap em <Link href="/conexoes" className="link">Conexões</Link>.</Aviso>}
        {cfg.usarIa && !ia && <Aviso>Sem IA ligada: o piloto usa a regra simples e o modelo de abertura. Para nota e texto sob medida, ligue o Gemini (ou outra) em <Link href="/conexoes" className="link">Conexões → IA</Link>.</Aviso>}
        {!conexoes.whatsapp?.ativo && <Aviso>WhatsApp desligado: os rascunhos ficam prontos, mas só saem quando você ligar em <Link href="/conexoes" className="link">Conexões</Link>.</Aviso>}
      </div>

      <section className="caixa mb-6 grid grid-cols-2 divide-linha sm:grid-cols-4 sm:divide-x">
        <Numero rotulo="Rascunhos para aprovar" valor={fila.rascunhos} />
        <Numero rotulo="Na fila de envio" valor={aprovados.length} />
        <Numero rotulo="Leads a avaliar" valor={fila.aAvaliar} />
        <Numero rotulo={`Buscas hoje (teto ${cfg.buscasPorDia})`} valor={buscasHoje} />
      </section>
      <p className="mb-8 text-[13px] text-tinta-3">
        {estado.rodandoDesde ? "Rodando um ciclo agora." : cfg.ligado ? `Próximo ciclo: ${proximo && proximo.getTime() > Date.now() ? dataHora(proximo) : "no próximo minuto"}.` : "Desligado: só roda pelo botão ou pela API."}
        {ultimo && ` Último (${quando(ultimo.em)}): ${resumo(ultimo)}`}
      </p>

      <Caixa
        className="mb-8"
        icone="entrada"
        titulo="Primeiras mensagens para aprovar"
        sub="Edite à vontade. Fila: sai sozinha respeitando intervalo, horário e limite do dia. Enviar já: sai agora."
        acoes={
          rascunhos.length > 1 ? (
            <Form acao={aprovarTodosPiloto.bind(null, rascunhos.map((r) => r.id))}>
              <Enviar className="btn btn-acao btn-sm">Pôr todos na fila ({rascunhos.length})</Enviar>
            </Form>
          ) : null
        }
      >
        {rascunhos.length === 0 ? (
          <Vazio icone="robo" titulo="Nada esperando você" texto={cfg.ligado ? "Quando o piloto achar e avaliar leads novos, as mensagens aparecem aqui." : "Ligue o piloto (ou rode um ciclo) para ele buscar e escrever."} />
        ) : (
          <ul className="flex flex-col gap-4">
            {rascunhos.map((r) => {
              const n = r.negocio;
              const site = classificarSite(n.site);
              return (
                <li key={r.id} className="rounded-xl border border-linha p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Link href={`/negocios/${n.id}`} className="text-[15px] font-semibold hover:underline">
                      {n.nome}
                    </Link>
                    {n.pontuacao !== null && <span className={`selo ${corDaNota(n.pontuacao)}`}>nota {n.pontuacao}</span>}
                    {r.porIa && <span className="selo">IA</span>}
                  </div>
                  <p className="mb-3 text-[13px] text-tinta-3">
                    {[n.categoria, n.cidade, n.nota !== null ? `${n.nota}★ (${n.avaliacoes ?? 0})` : null, site.tipo === "nenhum" ? "sem site" : site.rotulo].filter(Boolean).join(" · ")}
                    {n.linkMaps && (
                      <>
                        {" · "}
                        <a href={n.linkMaps} target="_blank" rel="noreferrer" className="link">
                          Maps
                        </a>
                      </>
                    )}
                    {r.transcricao && <span className="mt-1 block">{r.transcricao}</span>}
                  </p>
                  <Form acao={decidirPiloto.bind(null, r.id)} className="flex flex-col gap-3">
                    <textarea name="texto" rows={3} defaultValue={r.texto} className="campo text-[14px]" aria-label={`Mensagem para ${n.nome}`} />
                    <div className="flex flex-wrap gap-2">
                      <Enviar name="acao" value="fila" className="btn btn-acao btn-sm">
                        Aprovar (fila)
                      </Enviar>
                      <Enviar name="acao" value="agora" className="btn btn-linha btn-sm">
                        Enviar já
                      </Enviar>
                      <Enviar name="acao" value="descartar" className="btn btn-linha btn-sm">
                        Descartar texto
                      </Enviar>
                      <Enviar name="acao" value="fora" className="btn btn-perigo btn-sm">
                        Fora do perfil
                      </Enviar>
                    </div>
                  </Form>
                </li>
              );
            })}
          </ul>
        )}
      </Caixa>

      {aprovados.length > 0 && (
        <Caixa className="mb-8" icone="enviar" titulo="Fila de envio" sub="Sai uma por vez, quando as travas deixarem (o relógio confere a cada minuto, com o piloto ligado).">
          <ul className="divide-y divide-linha">
            {aprovados.map((a, i) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-semibold">
                    {i + 1}. {a.negocio.nome} <span className="font-normal text-tinta-3">{a.negocio.cidade}</span>
                  </p>
                  <p className="mt-0.5 text-[13px] text-tinta-2">{a.texto}</p>
                </div>
                <Form acao={decidirPiloto.bind(null, a.id)}>
                  <Enviar name="acao" value="voltar" className="btn btn-linha btn-sm">
                    Tirar da fila
                  </Enviar>
                </Form>
              </li>
            ))}
          </ul>
        </Caixa>
      )}

      <Caixa className="mb-8" icone="fluxo" titulo="Como o piloto trabalha" sub="A cada ciclo: busca uma combinação nicho × cidade (só se a fila estiver curta), avalia os leads novos e escreve.">
        <Form acao={salvarConfigPiloto} className="grid gap-5 md:grid-cols-2">
          <Campo rotulo="Nichos" dica="Um por linha (ou separados por vírgula). Ex.: barbearia, pet shop, clínica de estética.">
            <textarea name="nichos" rows={4} defaultValue={cfg.nichos.join("\n")} className="campo text-[14px]" />
          </Campo>
          <Campo rotulo="Cidades" dica={`Uma por linha, com estado se precisar (Campinas, SP). ${combos.length} combinações; próxima: ${combos.length ? `${combos[estado.cursor % combos.length]!.nicho} em ${combos[estado.cursor % combos.length]!.cidade}` : "—"}.`}>
            <textarea name="cidades" rows={4} defaultValue={cfg.cidades.join("\n")} className="campo text-[14px]" />
          </Campo>

          <div className="grid grid-cols-2 gap-3">
            <Campo rotulo="Rodar a cada (min)">
              <input name="intervaloMin" type="number" min={5} max={1440} defaultValue={cfg.intervaloMin} className="campo num" />
            </Campo>
            <Campo rotulo="Buscas por dia (teto)">
              <input name="buscasPorDia" type="number" min={0} max={100} defaultValue={cfg.buscasPorDia} className="campo num" />
            </Campo>
            <Campo rotulo="Lugares por busca">
              <input name="porBusca" type="number" min={1} max={20} defaultValue={cfg.porBusca} className="campo num" />
            </Campo>
            <Campo rotulo="Buscar quando a fila tiver menos de">
              <input name="filaMinima" type="number" min={1} max={200} defaultValue={cfg.filaMinima} className="campo num" />
            </Campo>
            <Campo rotulo="Leads avaliados por ciclo">
              <input name="avaliarPorCiclo" type="number" min={1} max={30} defaultValue={cfg.avaliarPorCiclo} className="campo num" />
            </Campo>
            <Campo rotulo="Nota mínima (0 a 100)" dica="Abaixo disso só guarda a nota.">
              <input name="notaMinima" type="number" min={0} max={100} defaultValue={cfg.notaMinima} className="campo num" />
            </Campo>
          </div>

          <div className="flex flex-col gap-4">
            <label className="flex items-start gap-2.5 text-[14px]">
              <input type="checkbox" name="semSite" value="1" defaultChecked={cfg.semSite} className="mt-1" />
              <span>
                <strong>Só quem não tem site próprio</strong>
                <span className="block text-[13px] text-tinta-3">Instagram, Linktree e WhatsApp não contam como site.</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-[14px]">
              <input type="checkbox" name="usarIa" value="1" defaultChecked={cfg.usarIa} className="mt-1" />
              <span>
                <strong>Usar a IA para dar nota e escrever</strong>
                <span className="block text-[13px] text-tinta-3">{ia ? `Usa a IA ligada em Conexões (${ia}). Gasto aparece em Custos e respeita o teto das Travas.` : "Nenhuma IA ligada agora: vale a regra simples."}</span>
              </span>
            </label>
            <Campo rotulo="Gerar prévia para quem passar da nota" dica="A prévia fica pronta para você mandar depois. A primeira mensagem nunca leva link.">
              <select name="modeloPreviaId" defaultValue={cfg.modeloPreviaId} className="campo">
                <option value="">Não gerar</option>
                {modelos.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nome}
                  </option>
                ))}
              </select>
            </Campo>
          </div>

          <div className="md:col-span-2">
            <Campo rotulo="Primeira mensagem sem IA" dica="Usada quando a IA está desligada ou falha. Aceita {{nome}}, {{cidade}} e {{categoria}}. Sem link, sem preço: só uma pergunta fácil de responder.">
              <textarea name="abertura" rows={2} defaultValue={cfg.abertura} className="campo text-[14px]" />
            </Campo>
          </div>
          <div className="md:col-span-2">
            <Enviar>Salvar</Enviar>
          </div>
        </Form>
      </Caixa>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Caixa icone="atividade" titulo="Últimos ciclos">
          {estado.historico.length === 0 ? (
            <p className="text-[14px] text-tinta-3">Nenhum ciclo ainda.</p>
          ) : (
            <ul className="divide-y divide-linha">
              {estado.historico.slice(0, 12).map((h) => (
                <li key={h.em} className="py-2.5 text-[13px]">
                  <span className="num text-tinta-3">{dataHora(h.em)}</span> · <span className="text-tinta-3">{h.disparo === "relogio" ? "sozinho" : h.disparo === "painel" ? "botão" : "API"}, {h.segundos}s</span>
                  <span className="block text-tinta-2">{resumo(h)}</span>
                  {h.avisos.map((a) => (
                    <span key={a} className="block text-tinta-3">
                      {a}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </Caixa>
        <Caixa icone="relogio" titulo="Rodar sem o painel aberto">
          <div className="flex flex-col gap-3 text-[14px] text-tinta-2">
            <p>
              Com o piloto ligado, o próprio servidor roda o ciclo sozinho (<code>npm run tudo</code>, <code>npm start</code> ou PM2 na VPS). Não precisa do Claude, do Gemini nem do navegador aberto.
            </p>
            <p>
              Na Vercel (ou se preferir um agendador de fora: cron, n8n, cron-job.org), crie uma chave em <Link href="/chaves" className="link">API e chaves</Link> e chame a cada 30 min:
            </p>
            <pre className="overflow-x-auto rounded-lg bg-rebaixo p-3 text-[12px]">{curl}</pre>
            <Copiar texto={curl} className="btn btn-linha btn-sm self-start" />
          </div>
        </Caixa>
      </div>
    </>
  );
}
