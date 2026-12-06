import { useCallback, useEffect, useState } from 'react'
import { avisar } from '../lib/aviso'
import { supabase, brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { enviarAnexo, fmtData, hoje, numero } from '../lib/dados'
import { isoDe } from '../lib/financas'
import FormaPagamento, { nomeForma } from './FormaPagamento'

type Fixa = { id: string; descricao: string; valor: number | null; dia_vencimento: number; categoria_id: string | null; forma: string | null; conta_id: string | null; ativo: boolean; pix_chave?: string | null; beneficiario?: string | null }
export type Venc = {
  id: string; conta_fixa_id: string | null; descricao: string; valor: number | null; vencimento: string; categoria_id: string | null
  status: 'aberta' | 'paga'; linha_digitavel: string | null; boleto_path: string | null; comprovante_path: string | null; pago_em: string | null; lancamento_id: string | null
  beneficiario?: string | null; pix_copia_cola?: string | null; origem?: string | null; alerta?: string | null
  forma?: string | null; pix_chave?: string | null
}

const vazioFixa = { id: '', descricao: '', valor: '', dia: '10', categoria_id: '', forma: 'boleto', conta_id: '', pixChave: '', beneficiario: '' }
const vazioAvulso = { descricao: '', valor: '', vencimento: hoje(), categoria_id: '', linha: '', forma: 'boleto', pixChave: '', beneficiario: '' }

// Garante que cada conta fixa ativa tenha o vencimento do mês atual e do próximo.
export async function gerarVencimentos() {
  const { data: fixas } = await supabase.from('contas_fixas').select('*').is('excluido_em', null).eq('ativo', true)
  if (!fixas?.length) return
  const [y, m] = hoje().split('-').map(Number)
  const linhas = []
  for (const f of fixas as Fixa[]) {
    for (const k of [0, 1]) {
      linhas.push({ conta_fixa_id: f.id, descricao: f.descricao, valor: f.valor, vencimento: isoDe(y, m + k, f.dia_vencimento), categoria_id: f.categoria_id, forma: f.forma, pix_chave: f.pix_chave ?? null, beneficiario: f.beneficiario ?? null })
    }
  }
  await supabase.from('vencimentos').upsert(linhas, { onConflict: 'conta_fixa_id,vencimento', ignoreDuplicates: true })
}

export function situacaoVenc(v: Venc, hj = hoje()) {
  if (v.status === 'paga') return { rotulo: `Paga ${fmtData(v.pago_em ?? '')}`, classe: 'ok' }
  const dias = Math.round((new Date(v.vencimento + 'T12:00').getTime() - new Date(hj + 'T12:00').getTime()) / 864e5)
  if (dias < 0) return { rotulo: `Vencida há ${-dias} dia${dias === -1 ? '' : 's'}, sem comprovante`, classe: 'vermelho' }
  if (dias === 0) return { rotulo: 'Vence hoje', classe: 'vermelho' }
  if (dias <= 3) return { rotulo: `Vence em ${dias} dia${dias === 1 ? '' : 's'}`, classe: 'amarelo' }
  return { rotulo: `Vence ${fmtData(v.vencimento)}`, classe: 'mut' }
}

export default function Vencimentos({ base, onMudou, novaFixa, recarregarBase }: { base: Base; onMudou: () => void; novaFixa?: boolean; recarregarBase?: () => void }) {
  // Contas do mês: categorias do grupo Custos fixos que aparecem todo mês em A pagar.
  const gruposFixos = base.grupos.filter((g) => /custos? fixos?/i.test(g.nome)).map((g) => g.id)
  const doGrupo = base.categorias.filter((c) => c.tipo === 'despesa' && c.grupo_id && gruposFixos.includes(c.grupo_id)).sort((a, b) => a.nome.localeCompare(b.nome))
  const mensais = doGrupo.filter((c) => c.conta_mensal !== false)
  const foraDasFixas = doGrupo.filter((c) => c.conta_mensal === false)
  const [editCat, setEditCat] = useState<{ id: string; nome: string; grupo_id: string } | null>(null)
  const [confirmaCat, setConfirmaCat] = useState<string | null>(null)
  async function mudarCat(id: string, dados: Record<string, unknown>, msg: string) {
    const { error } = await supabase.from('categorias').update(dados).eq('id', id)
    if (error) { setErro('Não foi possível salvar. Tente de novo.'); return }
    setEditCat(null); setConfirmaCat(null); avisar(msg); recarregarBase?.(); onMudou()
  }
  async function excluirCat(id: string, nome: string) {
    // Some da lista e do orçamento; lançamentos antigos mantêm a categoria (dá para restaurar pela Lixeira).
    await mudarCat(id, { excluido_em: new Date().toISOString() }, `${nome} excluída (dá para restaurar na Lixeira)`)
  }
  const [fixas, setFixas] = useState<Fixa[]>([])
  const [verFixas, setVerFixas] = useState(!!novaFixa)
  const [formFixa, setFormFixa] = useState<typeof vazioFixa | null>(novaFixa ? { ...vazioFixa } : null)
  const [avulso, setAvulso] = useState<typeof vazioAvulso & { arquivo: File | null; pago?: boolean | null } | null>(null)
  const [msgEmail, setMsgEmail] = useState('')
  const [buscando, setBuscando] = useState(false)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [confirma, setConfirma] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    await gerarVencimentos()
    const f = await supabase.from('contas_fixas').select('*').is('excluido_em', null).order('dia_vencimento')
    setFixas((f.data ?? []) as Fixa[])
    onMudou()
  }, [onMudou])
  useEffect(() => { carregar() }, [carregar])

  const hj = hoje()
  const nomeCat = (id: string | null) => base.categorias.find((c) => c.id === id)?.nome ?? '—'
  const despesas = base.categorias.filter((c) => c.tipo === 'despesa')

  async function salvarFixa(e: React.FormEvent) {
    e.preventDefault(); setErro('')
    if (!formFixa) return
    const dia = parseInt(formFixa.dia)
    if (!formFixa.descricao.trim()) { setErro('Informe a descrição.'); return }
    if (!(dia >= 1 && dia <= 31)) { setErro('Dia entre 1 e 31.'); return }
    if (!formFixa.categoria_id) { setErro('Escolha a categoria.'); return }
    if (formFixa.forma === 'pix' && !formFixa.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    const dados = {
      descricao: formFixa.descricao.trim(), valor: formFixa.valor.trim() ? numero(formFixa.valor) : null, dia_vencimento: dia,
      categoria_id: formFixa.categoria_id, forma: formFixa.forma, conta_id: formFixa.conta_id || null,
      pix_chave: formFixa.forma === 'pix' ? formFixa.pixChave.trim() : null,
      beneficiario: formFixa.forma === 'pix' || formFixa.forma === 'dinheiro' ? formFixa.beneficiario.trim() || null : null,
    }
    const { error } = formFixa.id ? await supabase.from('contas_fixas').update(dados).eq('id', formFixa.id) : await supabase.from('contas_fixas').insert(dados)
    if (error) { setErro('Não foi possível salvar.'); return }
    if (formFixa.id) {
      // Atualiza os vencimentos ainda em aberto desta conta (valor estimado, descrição e categoria).
      await supabase.from('vencimentos').update({ descricao: dados.descricao, valor: dados.valor, categoria_id: dados.categoria_id, forma: dados.forma, pix_chave: dados.pix_chave, beneficiario: dados.beneficiario })
        .eq('conta_fixa_id', formFixa.id).eq('status', 'aberta').gte('vencimento', hj)
    }
    setFormFixa(null); carregar()
  }

  async function excluirFixa(id: string) {
    await supabase.from('contas_fixas').update({ excluido_em: new Date().toISOString(), ativo: false }).eq('id', id)
    await supabase.from('vencimentos').update({ excluido_em: new Date().toISOString() }).eq('conta_fixa_id', id).eq('status', 'aberta').gt('vencimento', hj)
    setConfirma(null); carregar()
  }

  async function salvarAvulso() {
    if (!avulso) return
    setErro('')
    const v = numero(avulso.valor)
    if (!avulso.descricao.trim() || !v) { setErro('Informe descrição e valor.'); return }
    if (!avulso.categoria_id) { setErro('Escolha a categoria.'); return }
    if (avulso.vencimento < hj && avulso.pago == null) { setErro('Essa conta já foi paga? Escolha Sim ou Não.'); return }
    if (avulso.forma === 'pix' && !avulso.pago && !avulso.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    setOcupado(true)
    try {
      const boleto_path = avulso.arquivo ? await enviarAnexo(avulso.arquivo) : null
      if (avulso.pago) {
        // Já paga: vira um gasto lançado (não fica em aberto).
        const { error } = await supabase.from('lancamentos').insert({ tipo: 'despesa', descricao: avulso.descricao.trim(), estabelecimento: avulso.descricao.trim(), valor: v, data: avulso.vencimento, categoria_id: avulso.categoria_id, origem: avulso.forma, anexo_path: boleto_path, status_categoria: 'confirmada', categorizado_por: 'manual' })
        if (error) throw error
        setAvulso(null); carregar(); return
      }
      const { error } = await supabase.from('vencimentos').insert({
        descricao: avulso.descricao.trim(), valor: v, vencimento: avulso.vencimento, categoria_id: avulso.categoria_id,
        linha_digitavel: avulso.forma === 'boleto' ? avulso.linha.replace(/\D/g, '') || null : null, boleto_path,
        forma: avulso.forma, pix_chave: avulso.forma === 'pix' ? avulso.pixChave.trim() : null,
        beneficiario: avulso.forma === 'pix' || avulso.forma === 'dinheiro' ? avulso.beneficiario.trim() || null : null,
      })
      if (error) throw error
      setAvulso(null); carregar()
    } catch { setErro('Não foi possível salvar.') } finally { setOcupado(false) }
  }

  // Lê agora a caixa de e-mail dos boletos (o agendador também faz isso a cada 15 minutos).
  async function buscarEmails() {
    setBuscando(true); setMsgEmail('')
    const { data, error } = await supabase.functions.invoke('boletos-email', { body: {} })
    setBuscando(false)
    if (error || data?.erro) { setMsgEmail(data?.erro === 'login_recusado' ? 'O Gmail recusou o acesso: confira a senha de app.' : 'Não consegui ler o e-mail agora.'); return }
    const partes = [data.boletos ? `${data.boletos} boleto${data.boletos > 1 ? 's' : ''} novo${data.boletos > 1 ? 's' : ''}` : '', data.holerites ? `${data.holerites} holerite${data.holerites > 1 ? 's' : ''} para conferir em Renda` : ''].filter(Boolean)
    setMsgEmail(partes.length ? partes.join(' · ') + '.' : 'Nada novo.')
    if (data.boletos) carregar()
  }

  return (
    <div className="ferramentas">
      <div className="linha">
        {!avulso && <button className="sec" onClick={() => { setAvulso({ ...vazioAvulso, arquivo: null }); setErro('') }}>+ Conta avulsa</button>}
        <button className="sec" onClick={() => setVerFixas(!verFixas)}>{verFixas ? 'Fechar contas fixas' : `Contas fixas (${mensais.length + fixas.length})`}</button>
        <button className="sec" disabled={buscando} onClick={buscarEmails}>{buscando ? 'Lendo e-mails…' : 'Buscar no e-mail'}</button>
      </div>
      {msgEmail && <p className="mut sm">{msgEmail}</p>}
      <p className="mut sm">Boletos encaminhados para urcontas19@gmail.com entram na lista sozinhos. Uma conta só vira paga com comprovante.</p>

      {avulso && (
        <div className="form bloco">
          <label>Descrição<input value={avulso.descricao} onChange={(e) => setAvulso({ ...avulso, descricao: e.target.value })} placeholder="Ex.: IPTU parcela 3" /></label>
          <div className="duas">
            <label>Valor (R$)<input inputMode="decimal" value={avulso.valor} onChange={(e) => setAvulso({ ...avulso, valor: e.target.value })} /></label>
            <label>Vencimento<input type="date" value={avulso.vencimento} onChange={(e) => setAvulso({ ...avulso, vencimento: e.target.value, pago: null })} /></label>
          </div>
          {avulso.vencimento && avulso.vencimento < hj && (
            <div className="opcoes"><span className="mut sm">Essa conta já foi paga?</span>
              <button type="button" className={avulso.pago === true ? 'on' : ''} onClick={() => setAvulso({ ...avulso, pago: true })}>Sim, já paguei</button>
              <button type="button" className={avulso.pago === false ? 'on' : ''} onClick={() => setAvulso({ ...avulso, pago: false })}>Não, está atrasada</button>
            </div>
          )}
          <label>Categoria<select value={avulso.categoria_id} onChange={(e) => setAvulso({ ...avulso, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
          <FormaPagamento forma={avulso.forma} pixChave={avulso.pixChave} beneficiario={avulso.beneficiario} onChange={(x) => setAvulso({ ...avulso, ...x })} />
          {avulso.forma === 'boleto' && <label>Código de barras (opcional)<input inputMode="numeric" value={avulso.linha} onChange={(e) => setAvulso({ ...avulso, linha: e.target.value })} /></label>}
          <label>{avulso.forma === 'boleto' ? 'Boleto (opcional)' : 'Conta ou recibo (opcional)'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setAvulso({ ...avulso, arquivo: e.target.files?.[0] ?? null })} /></label>
          {erro && <p className="erro">{erro}</p>}
          <div className="linha"><button className="pri" disabled={ocupado} onClick={salvarAvulso}>Salvar</button><button className="sec" onClick={() => setAvulso(null)}>Cancelar</button></div>
        </div>
      )}

      <div className="sub">
        {verFixas && (
          <>
            <h3 className="sm">Contas do mês</h3>
            <p className="mut sm">Aparecem todo mês em A pagar para você informar valor e vencimento. Essenciais não podem deixar de ser pagas; opcionais dá para adiar ou cortar no aperto.</p>
            <ul className="itens">
              {mensais.map((c) => (
                <li key={c.id} className="coluna">
                  {editCat?.id === c.id ? (
                    <div className="form bloco">
                      <label>Nome<input value={editCat.nome} onChange={(e) => setEditCat({ ...editCat, nome: e.target.value })} /></label>
                      <label>Grupo do orçamento<select value={editCat.grupo_id} onChange={(e) => setEditCat({ ...editCat, grupo_id: e.target.value })}>{base.grupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}</select></label>
                      {!gruposFixos.includes(editCat.grupo_id) && <p className="dica">Fora de Custos fixos, ela deixa de aparecer em A pagar.</p>}
                      <div className="linha">
                        <button className="pri" disabled={!editCat.nome.trim()} onClick={() => mudarCat(c.id, { nome: editCat.nome.trim(), grupo_id: editCat.grupo_id }, 'Conta fixa atualizada')}>Salvar</button>
                        <button className="sec" onClick={() => setEditCat(null)}>Cancelar</button>
                      </div>
                    </div>
                  ) : <>
                    <div className="linha-item"><div className="item-txt"><strong>{c.nome}</strong>
                      <span className="mut sm">{c.essencial === false ? 'Opcional · dá para adiar ou cortar no aperto' : 'Essencial · não pode deixar de ser paga'}</span></div>
                      <div className="segmento duas-op mini" role="radiogroup" aria-label={`${c.nome}: essencial ou opcional`}>
                        <button type="button" role="radio" aria-checked={c.essencial !== false} className={c.essencial !== false ? 'on' : ''} onClick={() => c.essencial === false && mudarCat(c.id, { essencial: true }, `${c.nome} agora é essencial`)}>Essencial</button>
                        <button type="button" role="radio" aria-checked={c.essencial === false} className={c.essencial === false ? 'on' : ''} onClick={() => c.essencial !== false && mudarCat(c.id, { essencial: false }, `${c.nome} agora é opcional`)}>Opcional</button>
                      </div></div>
                    <div className="linha acoes-item">
                      <button className="link" onClick={() => { setEditCat({ id: c.id, nome: c.nome, grupo_id: c.grupo_id ?? '' }); setConfirmaCat(null) }}>Editar</button>
                      <button className="link" onClick={() => mudarCat(c.id, { conta_mensal: false }, `${c.nome} saiu das contas fixas`)}>Tirar das contas fixas</button>
                      {confirmaCat === c.id
                        ? <button className="link perigo-txt" onClick={() => excluirCat(c.id, c.nome)}>Confirmar exclusão</button>
                        : <button className="link" onClick={() => setConfirmaCat(c.id)}>Excluir</button>}
                    </div>
                    {confirmaCat === c.id && <p className="mut sm">Excluir tira {c.nome} também do orçamento. Para só parar de aparecer em A pagar, use "Tirar das contas fixas".</p>}
                  </>}
                </li>
              ))}
            </ul>
            {foraDasFixas.length > 0 && <>
              <p className="mut sm">Fora das contas fixas (seguem no orçamento): {foraDasFixas.map((c, i) => <span key={c.id}>{i ? ' · ' : ''}{c.nome} <button className="link" onClick={() => mudarCat(c.id, { conta_mensal: true }, `${c.nome} voltou para as contas fixas`)}>voltar</button></span>)}</p>
            </>}
            <h3 className="sm">Com valor e dia fixos</h3>
            <p className="mut sm">Contas que se repetem com o mesmo valor e dia: entram sozinhas em A pagar.</p>
            {!formFixa && <button className="sec" onClick={() => { setFormFixa({ ...vazioFixa }); setErro('') }}>+ Conta fixa</button>}
            {formFixa && (
              <form className="form bloco" onSubmit={salvarFixa}>
                <label>Descrição<input value={formFixa.descricao} onChange={(e) => setFormFixa({ ...formFixa, descricao: e.target.value })} placeholder="Ex.: Energia" /></label>
                <div className="duas">
                  <label>Valor estimado (R$)<input inputMode="decimal" value={formFixa.valor} onChange={(e) => setFormFixa({ ...formFixa, valor: e.target.value })} placeholder="Opcional" /></label>
                  <label>Vence todo dia<input inputMode="numeric" value={formFixa.dia} onChange={(e) => setFormFixa({ ...formFixa, dia: e.target.value.replace(/\D/g, '') })} /></label>
                </div>
                <label>Categoria<select value={formFixa.categoria_id} onChange={(e) => setFormFixa({ ...formFixa, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
                <div className="duas">
                  <label>Conta<select value={formFixa.conta_id} onChange={(e) => setFormFixa({ ...formFixa, conta_id: e.target.value })}><option value="">Opcional</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
                </div>
                <FormaPagamento forma={formFixa.forma} pixChave={formFixa.pixChave} beneficiario={formFixa.beneficiario} onChange={(x) => setFormFixa({ ...formFixa, ...x })} />
                {erro && <p className="erro">{erro}</p>}
                <div className="linha"><button className="pri">Salvar</button><button type="button" className="sec" onClick={() => setFormFixa(null)}>Cancelar</button></div>
              </form>
            )}
            <ul className="itens">
              {fixas.map((f) => (
                <li key={f.id} className="coluna">
                  <div className="linha-item">
                    <div className="item-txt"><strong>{f.descricao}</strong><span className="mut sm">Todo dia {f.dia_vencimento} · {nomeCat(f.categoria_id)} · {nomeForma(f.forma)}{f.forma === 'pix' && f.pix_chave ? ` · ${f.beneficiario ? f.beneficiario + ' · ' : ''}${f.pix_chave}` : ''}</span></div>
                    <span className="valor">{f.valor != null ? brl(f.valor) : '—'}</span>
                  </div>
                  <div className="linha acoes-item">
                    <button className="link" onClick={() => setFormFixa({ id: f.id, descricao: f.descricao, valor: f.valor != null ? String(f.valor).replace('.', ',') : '', dia: String(f.dia_vencimento), categoria_id: f.categoria_id ?? '', forma: f.forma ?? 'boleto', conta_id: f.conta_id ?? '', pixChave: f.pix_chave ?? '', beneficiario: f.beneficiario ?? '' })}>Editar</button>
                    {confirma === f.id ? <button className="link perigo-txt" onClick={() => excluirFixa(f.id)}>Confirmar exclusão</button> : <button className="link" onClick={() => setConfirma(f.id)}>Excluir</button>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
