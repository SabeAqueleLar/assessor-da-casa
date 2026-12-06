import { useState } from 'react'
import type { Base } from '../lib/dados'
import Orcamento from './Orcamento'
import Lancamentos from './Lancamentos'
import type { Aba } from './Shell'
import type { Espaco } from '../lib/projetos'

// Aba Mês: o painel do orçamento e o extrato de lançamentos no mesmo lugar.
export default function Mes({ base, iaAtiva, recarregarBase, irPara, inicial, espaco, uid, meuNome }: { base: Base; iaAtiva: boolean; recarregarBase: () => void; irPara: (aba: Aba, sub?: string) => void; inicial?: 'painel' | 'lancamentos'; espaco: Espaco; uid: string; meuNome: string }) {
  const [sub, setSub] = useState<'painel' | 'lancamentos'>(inicial ?? 'painel')
  return (
    <section className="pilha limpo">
      <div className="subabas duas linha-abas" role="group" aria-label="Seções do mês">
        <button aria-pressed={sub === 'painel'} className={sub === 'painel' ? 'on' : ''} onClick={() => setSub('painel')}>Resumo</button>
        <button aria-pressed={sub === 'lancamentos'} className={sub === 'lancamentos' ? 'on' : ''} onClick={() => setSub('lancamentos')}>Lançamentos</button>
      </div>
      {sub === 'painel' ? <Orcamento base={base} recarregarBase={recarregarBase} irPara={irPara} espaco={espaco} uid={uid} meuNome={meuNome} /> : <Lancamentos base={base} iaAtiva={iaAtiva} recarregarBase={recarregarBase} espaco={espaco} uid={uid} />}
    </section>
  )
}
