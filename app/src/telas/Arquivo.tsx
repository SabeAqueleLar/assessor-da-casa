import { useEffect, useMemo, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, linkAnexo, normalizar } from '../lib/dados'

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
export type Doc = { id: string; titulo: string; detalhe: string; valor: number | null; data: string; arquivos: { rotulo: string; caminho: string }[]; aberta?: boolean }

// Mesma lista que a tela mostra: o contador do menu Mais usa esta função, para os números baterem.
export async function carregarArquivo(base: Base): Promise<Doc[]> {
  const [v, f, l, h] = await Promise.all([
    supabase.from('vencimentos').select('id,descricao,valor,vencimento,status,pago_em,boleto_path,comprovante_path').is('excluido_em', null)
      .or('status.eq.paga,boleto_path.not.is.null'),
    supabase.from('faturas').select('id,cartao_id,competencia,pago_em,comprovante_path').is('excluido_em', null).eq('status', 'paga'),
    supabase.from('lancamentos').select('id,descricao,valor,data,anexo_path,vencimento_id').is('excluido_em', null).not('anexo_path', 'is', null).is('vencimento_id', null),
    supabase.from('holerites').select('id,competencia,valor_liquido,arquivo_path,receita_prevista_id').is('excluido_em', null).not('arquivo_path', 'is', null),
  ])
  const lista: Doc[] = []
  for (const x of v.data ?? []) {
    const arquivos = [x.boleto_path && { rotulo: 'Boleto', caminho: x.boleto_path }, x.comprovante_path && { rotulo: 'Comprovante', caminho: x.comprovante_path }].filter(Boolean) as Doc['arquivos']
    const paga = x.status === 'paga'
    lista.push({ id: 'v' + x.id, titulo: x.descricao, detalhe: paga ? `Conta · venceu ${fmtData(x.vencimento)}${x.pago_em ? ` · paga ${fmtData(x.pago_em)}` : ''}` : `Conta em aberto · vence ${fmtData(x.vencimento)}`, valor: x.valor, data: paga ? (x.pago_em ?? x.vencimento) : x.vencimento, arquivos, aberta: !paga })
  }
  for (const x of f.data ?? []) {
    const c = base.cartoes.find((k) => k.id === x.cartao_id)
    lista.push({ id: 'f' + x.id, titulo: `Fatura ${c?.apelido ?? 'cartão'}`, detalhe: `Cartão · ${MESES[Number(x.competencia.slice(5, 7)) - 1].toLowerCase()}${x.pago_em ? ` · paga ${fmtData(x.pago_em)}` : ''}`, valor: null, data: x.pago_em ?? x.competencia, arquivos: x.comprovante_path ? [{ rotulo: 'Comprovante', caminho: x.comprovante_path }] : [] })
  }
  for (const x of l.data ?? []) lista.push({ id: 'l' + x.id, titulo: x.descricao, detalhe: `Lançamento · ${fmtData(x.data)}`, valor: x.valor, data: x.data, arquivos: [{ rotulo: 'Comprovante', caminho: x.anexo_path! }] })
  for (const x of h.data ?? []) lista.push({ id: 'h' + x.id, titulo: `Holerite ${x.competencia.slice(5, 7)}/${x.competencia.slice(0, 4)}`, detalhe: 'Holerite', valor: x.valor_liquido, data: `${x.competencia}-28`, arquivos: [{ rotulo: 'Holerite', caminho: x.arquivo_path! }] })
  return lista.filter((d) => d.arquivos.length).sort((a, b) => b.data.localeCompare(a.data))
}

// Arquivo: boletos e comprovantes, das contas pagas e das que estão em aberto, organizado por mês.
export default function Arquivo({ base }: { base: Base }) {
  const [docs, setDocs] = useState<Doc[] | null>(null)
  const [busca, setBusca] = useState('')
  const [aberto, setAberto] = useState<string | null>(null)

  useEffect(() => { carregarArquivo(base).then(setDocs) }, [base])

  const porMes = useMemo(() => {
    const alvo = normalizar(busca)
    const grupos: Record<string, Doc[]> = {}
    for (const d of docs ?? []) {
      if (alvo && !normalizar(`${d.titulo} ${d.detalhe}`).includes(alvo)) continue
      ;(grupos[d.data.slice(0, 7)] ??= []).push(d)
    }
    return Object.entries(grupos).sort(([a], [b]) => b.localeCompare(a))
  }, [docs, busca])

  async function ver(caminho: string) { const u = await linkAnexo(caminho); if (u) window.open(u, '_blank', 'noopener') }

  return (
    <div className="cartao">
      <h2>Arquivo</h2>
      <p className="mut sm">Boletos, comprovantes e holerites, por mês. Contas em aberto aparecem com o boleto.</p>
      <div className="form"><input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar (ex.: escola, luz, Nubank)" aria-label="Buscar no arquivo" /></div>
      {docs === null ? <p className="mut">Carregando…</p> : !porMes.length ? <p className="mut sm">{busca ? 'Nada encontrado.' : 'Ainda não há documentos.'}</p> : (
        <ul className="arquivo-meses">
          {porMes.map(([mes, lista], idx) => {
            const abre = aberto === null ? idx === 0 || !!busca : aberto === mes || !!busca
            return (
              <li key={mes}>
                <button className="arquivo-mes" onClick={() => setAberto(abre && aberto === mes ? '' : mes)} aria-expanded={abre}>
                  <span>{MESES[Number(mes.slice(5)) - 1]} de {mes.slice(0, 4)}</span><span className="mut sm">{lista.length} {lista.length === 1 ? 'item' : 'itens'} {abre ? '▴' : '▾'}</span>
                </button>
                {abre && (
                  <ul className="itens">
                    {lista.map((d) => (
                      <li key={d.id} className="coluna">
                        <div className="linha-item">
                          <div className="item-txt"><strong>{d.titulo}</strong><span className="mut sm">{d.detalhe}</span></div>
                          <span className="valor">{d.valor != null ? brl(Number(d.valor)) : ''}</span>
                        </div>
                        <div className="linha acoes-item">{d.arquivos.map((a) => <button key={a.caminho} className="link" onClick={() => ver(a.caminho)}>Ver {a.rotulo.toLowerCase()}</button>)}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
