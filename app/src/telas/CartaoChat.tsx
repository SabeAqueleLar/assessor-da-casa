import { useState } from 'react'
import { Icone } from '../lib/icones'
import { brl } from '../lib/supabase'
import type { Base } from '../lib/dados'
import { fmtData, numero, ORIGENS } from '../lib/dados'
import { nomeProjeto, projetoPadrao, soEuPadrao } from '../lib/projetos'

// Lançamento mostrado dentro do chat: cada informação é um "chip" que o usuário toca para trocar.
export type Rascunho = {
  tipo: 'despesa' | 'receita'
  valor: number | null
  descricao: string
  estab: string | null
  data: string
  origem: string
  categoria_id: string | null
  cartao_id: string | null
  parcelas: number
  fonte: 'ia' | 'regra' | 'manual'
  duvida: boolean
  anexo_path: string | null
  pago?: boolean | null
  so_eu?: boolean
}
export type LancChat = { r: Rascunho; ids: string[]; estado: 'pendente' | 'salvando' | 'salvo' | 'desfeito'; falta?: string | null; autor?: string; aberta?: boolean; venc?: string; origem?: number; v?: number }
export type Campo = keyof Rascunho

// Chip com lista suspensa nativa (no Android abre a lista do sistema).
function ChipLista({ rotulo, valor, opcoes, grupos, onMudar, alerta, desativado }: {
  rotulo: string; valor: string; opcoes?: { id: string; nome: string }[]; grupos?: { nome: string; itens: { id: string; nome: string }[] }[]
  onMudar: (v: string) => void; alerta?: boolean; desativado?: boolean
}) {
  return (
    <label className={`chip${alerta ? ' alerta' : ''}`}>
      <span>{rotulo}</span><span className="seta" aria-hidden>▾</span>
      <select value={valor} disabled={desativado} onChange={(e) => onMudar(e.target.value)} aria-label={rotulo}>
        {!valor && <option value="">Escolher…</option>}
        {opcoes?.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
        {grupos?.map((g) => <optgroup key={g.nome} label={g.nome}>{g.itens.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}</optgroup>)}
      </select>
    </label>
  )
}

// Chip de texto: toca e vira um campo para digitar.
function ChipTexto({ rotulo, inicial, numerico, onMudar, alerta, desativado }: {
  rotulo: string; inicial: string; numerico?: boolean; onMudar: (v: string) => void; alerta?: boolean; desativado?: boolean
}) {
  const [editando, setEditando] = useState(false)
  const [v, setV] = useState(inicial)
  if (editando) {
    const fim = () => { setEditando(false); if (v.trim() && v !== inicial) onMudar(v.trim()) }
    return <input className="chip-campo" autoFocus inputMode={numerico ? 'decimal' : 'text'} value={v}
      onChange={(e) => setV(e.target.value)} onBlur={fim} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); fim() } if (e.key === 'Escape') setEditando(false) }} />
  }
  return <button type="button" className={`chip${alerta ? ' alerta' : ''}`} disabled={desativado} onClick={() => { setV(inicial); setEditando(true) }}>{rotulo}</button>
}

export default function CartaoChat({ base, l, onMudar, onDesfazer }: {
  base: Base; l: LancChat; onMudar: (campo: Campo, valor: string) => void; onDesfazer: () => void
}) {
  const { r } = l
  const des = l.estado === 'desfeito' || l.estado === 'salvando'
  const cats = base.categorias.filter((c) => c.tipo === r.tipo)
  const grupos = r.tipo === 'despesa'
    ? [...base.grupos.map((g) => ({ nome: g.nome, itens: cats.filter((c) => c.grupo_id === g.id) })), { nome: 'Outras', itens: cats.filter((c) => !c.grupo_id) }].filter((g) => g.itens.length)
    : [{ nome: 'Receitas', itens: cats }]
  const nomeCat = base.categorias.find((c) => c.id === r.categoria_id)?.nome
  const cartao = base.cartoes.find((c) => c.id === r.cartao_id)
  const ehCartao = r.origem === 'cartao' && r.tipo === 'despesa'
  // Onde aparece: escolha do lançamento ou, sem escolha, a regra de quem lançou.
  const autor = l.autor ?? ''
  const soEu = r.so_eu ?? soEuPadrao(base, autor, r.tipo, r.categoria_id)
  const projNome = nomeProjeto(base, projetoPadrao(base, autor))
  const podeMudarOnde = base.projetos.length > 0 && (l.estado === 'pendente' || l.estado === 'salvo') && !l.venc

  return (
    <div className={`lanc-chat ${l.estado}`}>
      <div className="chips">
        <ChipLista rotulo={r.tipo === 'despesa' ? 'Despesa' : 'Receita'} valor={r.tipo} desativado={des}
          opcoes={[{ id: 'despesa', nome: 'Despesa' }, { id: 'receita', nome: 'Receita' }]} onMudar={(v) => onMudar('tipo', v)} />
        <ChipTexto rotulo={r.valor != null ? brl(r.valor) : 'Valor?'} inicial={r.valor != null ? String(r.valor).replace('.', ',') : ''} numerico
          alerta={l.falta === 'valor'} desativado={des} onMudar={(v) => { if (numero(v)) onMudar('valor', v) }} />
        <ChipTexto rotulo={r.estab || r.descricao} inicial={r.estab || r.descricao} desativado={des} onMudar={(v) => onMudar('descricao', v)} />
      </div>
      <div className="chips">
        <ChipLista rotulo={nomeCat ?? 'Categoria?'} valor={r.categoria_id ?? ''} grupos={grupos} alerta={l.falta === 'categoria' || r.duvida}
          desativado={des} onMudar={(v) => onMudar('categoria_id', v)} />
        <ChipLista rotulo={ORIGENS.find((o) => o.id === r.origem)?.nome ?? 'Forma'} valor={r.origem} opcoes={ORIGENS} desativado={des}
          onMudar={(v) => onMudar('origem', v)} />
        <label className="chip"><span>{l.venc ? `vence ${fmtData(r.data)}` : fmtData(r.data)}</span><span className="seta" aria-hidden>▾</span>
          <input type="date" value={r.data} disabled={des} aria-label="Data" onChange={(e) => e.target.value && onMudar('data', e.target.value)} />
        </label>
        {podeMudarOnde && (
          <ChipLista rotulo={soEu ? '🔒 Só eu' : `👥 ${projNome}`} valor={soEu ? 'eu' : 'projeto'} desativado={des}
            opcoes={[{ id: 'projeto', nome: projNome }, { id: 'eu', nome: 'Só eu' }]} onMudar={(v) => onMudar('so_eu', v)} />
        )}
        {ehCartao && (
          <ChipLista rotulo={cartao ? cartao.apelido : 'Qual cartão?'} valor={r.cartao_id ?? ''} alerta={l.falta === 'cartao'} desativado={des}
            opcoes={base.cartoes.map((c) => ({ id: c.id, nome: `${c.apelido}${c.final4 ? ` ·${c.final4}` : ''}` }))} onMudar={(v) => onMudar('cartao_id', v)} />
        )}
        {ehCartao && (
          <ChipLista rotulo={r.parcelas > 1 ? `${r.parcelas}x` : 'À vista'} valor={String(r.parcelas)} desativado={des}
            opcoes={Array.from({ length: 24 }, (_, i) => ({ id: String(i + 1), nome: i ? `${i + 1}x` : 'À vista' }))} onMudar={(v) => onMudar('parcelas', v)} />
        )}
      </div>
      <div className="lanc-rodape sm">
        {l.estado === 'salvo' && (l.venc ? <span className="aviso-txt"><Icone nome="relogio" tamanho={14} /> Em aberto · aparece nos pagamentos até ser paga</span> : <span className="ok">✓ Lançado</span>)}
        {l.estado === 'salvando' && <span className="mut">Salvando…</span>}
        {l.estado === 'pendente' && (l.falta || r.valor == null || !r.categoria_id
          ? <span className="mut">Falta uma informação para lançar</span>
          : <button type="button" className="btn-acao leve" onClick={() => onMudar('data', r.data)}>Lançar</button>)}
        {l.estado === 'desfeito' && <span className="mut">Apagado</span>}
        {(l.estado === 'salvo' || l.estado === 'pendente') && (
          <button type="button" className="lixeira" onClick={onDesfazer} aria-label="Apagar este lançamento" title="Apagar">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg>
          </button>
        )}
      </div>
    </div>
  )
}
