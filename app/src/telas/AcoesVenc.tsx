import { useState } from 'react'
import { supabase } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { enviarAnexo, hoje, linkAnexo, numero, ORIGENS } from '../lib/dados'
import type { Venc } from './Vencimentos'
import FormaPagamento, { nomeForma, tipoChavePix } from './FormaPagamento'
import { avisar } from '../lib/aviso'

export type FixaResumo = { id: string; forma: string | null; conta_id: string | null; pix_chave?: string | null; beneficiario?: string | null }

// Ações de uma conta a pagar, dentro da lista "A pagar": forma de pagamento, Paguei (com comprovante), Editar, copiar código/chave, ver arquivos.
export default function AcoesVenc({ v, fixa, base, onMudou }: { v: Venc; fixa?: FixaResumo; base: Base; onMudou: () => void }) {
  const hj = hoje()
  const despesas = base.categorias.filter((c) => c.tipo === 'despesa')
  const forma = v.forma ?? fixa?.forma ?? (v.linha_digitavel || v.boleto_path ? 'boleto' : '')
  const pix = v.pix_chave ?? fixa?.pix_chave ?? ''
  const quem = v.beneficiario ?? fixa?.beneficiario ?? ''
  const [pagando, setPagando] = useState<{ valor: string; data: string; forma: string; conta_id: string; cartao_id: string; arquivo: File | null } | null>(null)
  const [edit, setEdit] = useState<{ valor: string; linha: string; arquivo: File | null; categoria_id: string; vencimento: string; forma: string; pixChave: string; beneficiario: string } | null>(null)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [copiado, setCopiado] = useState('')

  async function copiar(texto: string, qual: string) {
    try { await navigator.clipboard.writeText(texto); setCopiado(qual); setTimeout(() => setCopiado(''), 2000) } catch { /* sem permissão */ }
  }
  async function abrir(caminho: string) {
    const url = await linkAnexo(caminho)
    if (url) window.open(url, '_blank', 'noopener')
  }

  async function confirmarPagamento() {
    if (!pagando) return
    setErro('')
    const valor = numero(pagando.valor)
    if (!valor) { setErro('Informe o valor pago.'); return }
    if (!pagando.arquivo) { setErro('Anexe o comprovante (foto, print ou PDF). Sem ele a conta não é marcada como paga.'); return }
    if (pagando.forma === 'cartao' && !pagando.cartao_id) { setErro('Escolha o cartão.'); return }
    setOcupado(true)
    try {
      const caminho = await enviarAnexo(pagando.arquivo)
      const ehCartao = pagando.forma === 'cartao'
      const { data: lanc, error: e1 } = await supabase.from('lancamentos').insert({
        tipo: 'despesa', descricao: v.descricao, estabelecimento: v.descricao, valor, data: pagando.data,
        categoria_id: v.categoria_id, origem: pagando.forma, conta_id: ehCartao ? null : pagando.conta_id || null,
        cartao_id: ehCartao ? pagando.cartao_id : null, anexo_path: caminho, vencimento_id: v.id,
      }).select('id').single()
      if (e1) throw e1
      const { error: e2 } = await supabase.from('vencimentos').update({ status: 'paga', pago_em: pagando.data, comprovante_path: caminho, lancamento_id: lanc.id }).eq('id', v.id)
      if (e2) throw e2
      setPagando(null); onMudou()
      avisar(`${v.descricao} paga`)
    } catch { setErro('Não foi possível registrar. Tente de novo.') } finally { setOcupado(false) }
  }

  async function salvarEdicao() {
    if (!edit) return
    if (edit.forma === 'pix' && !edit.pixChave.trim()) { setErro('Informe a chave Pix de quem recebe.'); return }
    setOcupado(true)
    try {
      const boleto_path = edit.arquivo ? await enviarAnexo(edit.arquivo) : undefined
      await supabase.from('vencimentos').update({
        valor: edit.valor.trim() ? numero(edit.valor) : null,
        linha_digitavel: edit.forma === 'boleto' ? edit.linha.replace(/\D/g, '') || null : null,
        forma: edit.forma, pix_chave: edit.forma === 'pix' ? edit.pixChave.trim() : null,
        beneficiario: edit.forma === 'pix' || edit.forma === 'dinheiro' ? edit.beneficiario.trim() || null : null,
        categoria_id: edit.categoria_id || null, vencimento: edit.vencimento, alerta: null,
        ...(boleto_path ? { boleto_path } : {}),
      }).eq('id', v.id)
      setEdit(null); onMudou(); avisar('Conta atualizada')
    } finally { setOcupado(false) }
  }

  if (pagando) return (
    <div className="form bloco">
      <div className="duas">
        <label>Valor pago (R$)<input inputMode="decimal" value={pagando.valor} onChange={(e) => setPagando({ ...pagando, valor: e.target.value })} /></label>
        <label>Data<input type="date" value={pagando.data} onChange={(e) => setPagando({ ...pagando, data: e.target.value })} /></label>
      </div>
      <label>Como pagou<select value={pagando.forma} onChange={(e) => setPagando({ ...pagando, forma: e.target.value })}>{ORIGENS.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}</select></label>
      {pagando.forma === 'cartao'
        ? <label>Cartão<select value={pagando.cartao_id} onChange={(e) => setPagando({ ...pagando, cartao_id: e.target.value })}><option value="">Escolha</option>{base.cartoes.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>
        : <label>Saiu da conta<select value={pagando.conta_id} onChange={(e) => setPagando({ ...pagando, conta_id: e.target.value })}><option value="">Escolha</option>{base.contas.map((c) => <option key={c.id} value={c.id}>{c.apelido}</option>)}</select></label>}
      {pagando.forma === 'pix' && pix && (
        <p className="forma-info sm"><span className="chave">Chave Pix: {pix}</span> <button type="button" className="link" onClick={() => copiar(pix, 'chave')}>{copiado === 'chave' ? 'Copiada' : 'Copiar'}</button></p>
      )}
      <label>Comprovante (obrigatório)<input type="file" accept="image/*,application/pdf" onChange={(e) => setPagando({ ...pagando, arquivo: e.target.files?.[0] ?? null })} /></label>
      {erro && <p className="erro">{erro}</p>}
      <div className="linha"><button className="pri" disabled={ocupado} onClick={confirmarPagamento}>{ocupado ? 'Salvando…' : 'Confirmar pagamento'}</button><button className="sec" onClick={() => setPagando(null)}>Cancelar</button></div>
    </div>
  )

  if (edit) return (
    <div className="form bloco">
      <label>Valor (R$)<input inputMode="decimal" value={edit.valor} onChange={(e) => setEdit({ ...edit, valor: e.target.value })} /></label>
      <FormaPagamento forma={edit.forma} pixChave={edit.pixChave} beneficiario={edit.beneficiario} onChange={(x) => setEdit({ ...edit, ...x })} />
      {edit.forma === 'boleto' && <label>Código de barras<input inputMode="numeric" value={edit.linha} onChange={(e) => setEdit({ ...edit, linha: e.target.value })} /></label>}
      <div className="duas">
        <label>Vencimento<input type="date" value={edit.vencimento} onChange={(e) => setEdit({ ...edit, vencimento: e.target.value })} /></label>
        <label>Categoria<select value={edit.categoria_id} onChange={(e) => setEdit({ ...edit, categoria_id: e.target.value })}><option value="">Escolha</option>{despesas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></label>
      </div>
      <label>{edit.forma === 'boleto' ? 'Boleto' : 'Conta ou recibo'}<input type="file" accept="image/*,application/pdf" onChange={(e) => setEdit({ ...edit, arquivo: e.target.files?.[0] ?? null })} /></label>
      {erro && <p className="erro">{erro}</p>}
      <div className="linha"><button className="pri" disabled={ocupado} onClick={salvarEdicao}>Salvar</button><button className="sec" onClick={() => setEdit(null)}>Cancelar</button></div>
    </div>
  )

  return (
    <>
      {v.status === 'aberta' && (forma || v.alerta) && (
        <p className="forma-info sm">
          {forma && <span className={`etq etq-${forma}`}>{nomeForma(forma)}</span>}
          {forma === 'pix' && pix && <span className="chave">{quem ? `${quem} · ` : ''}{pix}{tipoChavePix(pix) ? <span className="mut"> ({tipoChavePix(pix)})</span> : null}</span>}
          {forma === 'dinheiro' && quem && <span className="chave">para {quem}</span>}
        </p>
      )}
      {v.alerta && v.status === 'aberta' && <p className="erro sm">{v.alerta}</p>}
      <div className="linha acoes-item">
        {v.status === 'aberta' && <button className="link forte" onClick={() => { setErro(''); setPagando({ valor: v.valor != null ? String(v.valor).replace('.', ',') : '', data: hj, forma: forma || 'boleto', conta_id: fixa?.conta_id ?? base.contas[0]?.id ?? '', cartao_id: base.cartoes[0]?.id ?? '', arquivo: null }) }}>Paguei</button>}
        {v.status === 'aberta' && <button className="link" onClick={() => { setErro(''); setEdit({ valor: v.valor != null ? String(v.valor).replace('.', ',') : '', linha: v.linha_digitavel ?? '', arquivo: null, categoria_id: v.categoria_id ?? '', vencimento: v.vencimento, forma: forma || 'boleto', pixChave: pix, beneficiario: quem }) }}>Editar</button>}
        {v.status === 'aberta' && forma === 'pix' && pix && <button className="link" onClick={() => copiar(pix, 'chave')}>{copiado === 'chave' ? 'Copiada' : 'Copiar chave Pix'}</button>}
        {v.status === 'aberta' && v.linha_digitavel && <button className="link" onClick={() => copiar(v.linha_digitavel!, 'linha')}>{copiado === 'linha' ? 'Copiado' : 'Copiar código'}</button>}
        {v.status === 'aberta' && v.pix_copia_cola && <button className="link" onClick={() => copiar(v.pix_copia_cola!, 'pixcc')}>{copiado === 'pixcc' ? 'Copiado' : 'Copiar Pix'}</button>}
        {v.boleto_path && <button className="link" onClick={() => abrir(v.boleto_path!)}>Ver boleto</button>}
        {v.comprovante_path && <button className="link" onClick={() => abrir(v.comprovante_path!)}>Ver comprovante</button>}
      </div>
    </>
  )
}
