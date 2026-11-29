// Escolha de como uma conta é paga: Boleto, Pix ou Dinheiro. No Pix, guarda a chave e o nome de quem recebe.

export type Forma = 'boleto' | 'pix' | 'dinheiro' | 'debito' | 'cartao' | 'outro'
export const FORMAS_CONTA: { id: Forma; nome: string }[] = [
  { id: 'boleto', nome: 'Boleto' }, { id: 'pix', nome: 'Pix' }, { id: 'dinheiro', nome: 'Dinheiro' },
]
export const nomeForma = (f: string | null | undefined) =>
  ({ boleto: 'Boleto', pix: 'Pix', dinheiro: 'Dinheiro', debito: 'Débito automático', cartao: 'Cartão', outro: 'Outro' } as Record<string, string>)[f ?? ''] ?? ''

// Identifica o tipo da chave só para mostrar ao lado (não bloqueia nada).
export function tipoChavePix(chave: string) {
  const k = chave.trim()
  if (!k) return ''
  if (k.includes('@')) return 'e-mail'
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return 'chave aleatória'
  const d = k.replace(/\D/g, '')
  if (k.startsWith('+') || /^\(?\d{2}\)?\s?9\d{4}-?\d{4}$/.test(k)) return 'celular'
  if (d.length === 11) return 'CPF ou celular'
  if (d.length === 14) return 'CNPJ'
  return ''
}

export default function FormaPagamento({ forma, pixChave, beneficiario, onChange }: {
  forma: string; pixChave: string; beneficiario: string
  onChange: (v: { forma: string; pixChave: string; beneficiario: string }) => void
}) {
  const outra = !FORMAS_CONTA.some((f) => f.id === forma)
  const tipo = tipoChavePix(pixChave)
  return (
    <div className="forma-pag">
      <span className="rotulo">Como paga</span>
      <div className="segmento" role="radiogroup" aria-label="Como paga">
        {FORMAS_CONTA.map((f) => (
          <button type="button" key={f.id} role="radio" aria-checked={forma === f.id} className={forma === f.id ? 'on' : ''}
            onClick={() => onChange({ forma: f.id, pixChave, beneficiario })}>{f.nome}</button>
        ))}
      </div>
      {outra && forma && <p className="mut sm">Hoje está como {nomeForma(forma)}. Toque numa opção acima para trocar.</p>}
      {forma === 'pix' && (
        <div className="duas">
          <label>Chave Pix{tipo && <span className="mut"> · {tipo}</span>}
            <input value={pixChave} onChange={(e) => onChange({ forma, pixChave: e.target.value, beneficiario })} placeholder="CPF, celular, e-mail ou aleatória" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </label>
          <label>Nome de quem recebe
            <input value={beneficiario} onChange={(e) => onChange({ forma, pixChave, beneficiario: e.target.value })} placeholder="Ex.: Seu João (jardineiro)" />
          </label>
        </div>
      )}
      {forma === 'dinheiro' && (
        <label>Pagar para (opcional)
          <input value={beneficiario} onChange={(e) => onChange({ forma, pixChave, beneficiario: e.target.value })} placeholder="Ex.: Dona Maria (diarista)" />
        </label>
      )}
    </div>
  )
}
