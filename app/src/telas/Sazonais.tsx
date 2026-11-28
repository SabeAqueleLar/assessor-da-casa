import { useCallback, useEffect, useState } from 'react'
import { supabase, brl } from '../lib/supabase'
import type { Base, Sazonal } from '../lib/dados'
import { fmtData, hoje, numero, provisaoMensal } from '../lib/dados'

const vazio = { id: '', nome: '', valor: '', data: '', grupo_id: '' }

export default function Sazonais({ base, recarregarBase }: { base: Base; recarregarBase: () => void }) {
  const [form, setForm] = useState<typeof vazio | null>(null)
  const [realizado, setRealizado] = useState<Record<string, number>>({})
  const [erro, setErro] = useState('')
  const [confirma, setConfirma] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    const { data } = await supabase.from('lancamentos').select('sazonal_id,valor').is('excluido_em', null).not('sazonal_id', 'is', null)
    const m: Record<string, number> = {}
    for (const l of data ?? []) m[l.sazonal_id as string] = (m[l.sazonal_id as string] ?? 0) + Number(l.valor)
    setRealizado(m)
  }, [])
  useEffect(() => { carregar() }, [carregar, base.sazonais])

  async function salvar(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!form) return
    const v = numero(form.valor)
    if (!form.nome.trim() || !v) { setErro('Informe nome e valor previsto.'); return }
    if (!form.data) { setErro('Informe a data estimada.'); return }
    const dados = { nome: form.nome.trim(), valor_previsto: v, data_estimada: form.data, grupo_id: form.grupo_id || null }
    const { error } = form.id ? await supabase.from('sazonais').update(dados).eq('id', form.id) : await supabase.from('sazonais').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    setForm(null); recarregarBase()
  }

  async function excluir(id: string) {
    await supabase.from('sazonais').update({ excluido_em: new Date().toISOString() }).eq('id', id)
    setConfirma(null); recarregarBase()
  }

  const hj = hoje()
  const futuros = base.sazonais.filter((z) => z.data_estimada.slice(0, 7) >= hj.slice(0, 7))
  const totalMes = futuros.reduce((s, z) => s + (realizado[z.id] ? 0 : provisaoMensal(Number(z.valor_previsto), z.data_estimada).porMes), 0)
  const nomeGrupo = (id: string | null) => base.grupos.find((g) => g.id === id)?.nome ?? 'Sem grupo'

  return (
    <div className="cartao">
      <div className="cab"><h2>Gastos sazonais</h2>
        {!form && <button className="sec" onClick={() => { setForm({ ...vazio }); setErro('') }}>+ Sazonal</button>}
      </div>
      <p className="mut sm">Gastos de uma ou poucas vezes no ano viram uma reserva mensal. Separar este mês: <strong>{brl(totalMes)}</strong>.</p>
      {form && (
        <form className="form bloco" onSubmit={salvar}>
          <label>Nome<input value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Ex.: IPVA, material escolar, Natal" /></label>
          <div className="duas">
            <label>Valor previsto (R$)<input inputMode="decimal" value={form.valor} onChange={(e) => setForm({ ...form, valor: e.target.value })} /></label>
            <label>Data estimada<input type="date" value={form.data} onChange={(e) => setForm({ ...form, data: e.target.value })} /></label>
          </div>
          <label>Grupo do orçamento<select value={form.grupo_id} onChange={(e) => setForm({ ...form, grupo_id: e.target.value })}><option value="">Escolha</option>{base.grupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select></label>
          {erro && <p className="erro">{erro}</p>}
          <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => setForm(null)}>Cancelar</button></div>
        </form>
      )}
      <ul className="itens">
        {base.sazonais.map((z: Sazonal) => {
          const p = provisaoMensal(Number(z.valor_previsto), z.data_estimada)
          const feito = realizado[z.id]
          return (
            <li key={z.id} className="coluna">
              <div className="linha-item">
                <div className="item-txt"><strong>{z.nome}</strong>
                  <span className="mut sm">{fmtData(z.data_estimada)}/{z.data_estimada.slice(2, 4)} · {nomeGrupo(z.grupo_id)} · {feito ? `realizado ${brl(feito)} (${feito > Number(z.valor_previsto) ? '+' : ''}${brl(feito - Number(z.valor_previsto))} vs previsto)` : p.meses > 0 ? `separar ${brl(p.porMes)}/mês por ${p.meses} ${p.meses === 1 ? 'mês' : 'meses'}` : 'data já passou'}</span></div>
                <span className="valor">{brl(z.valor_previsto)}</span>
              </div>
              <div className="linha acoes-item">
                <button className="link" onClick={() => setForm({ id: z.id, nome: z.nome, valor: String(z.valor_previsto).replace('.', ','), data: z.data_estimada, grupo_id: z.grupo_id ?? '' })}>Editar</button>
                {confirma === z.id ? <button className="link perigo-txt" onClick={() => excluir(z.id)}>Confirmar exclusão</button> : <button className="link" onClick={() => setConfirma(z.id)}>Excluir</button>}
              </div>
            </li>
          )
        })}
        {!base.sazonais.length && !form && <li className="mut">Nenhum gasto sazonal. Ex.: IPVA, IPTU, material escolar, aniversário do Bruno, Natal.</li>}
      </ul>
      <p className="mut sm">Ao lançar o gasto de verdade, escolha o sazonal no campo "É um gasto sazonal?" para comparar previsto e realizado.</p>
    </div>
  )
}
