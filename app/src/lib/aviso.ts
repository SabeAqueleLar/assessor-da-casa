// Aviso curto no rodapé ("Lançado · Desfazer"), visível por 4 segundos em qualquer tela.
export type Aviso = { texto: string; desfazer?: () => void | Promise<void> }

export function avisar(texto: string, desfazer?: Aviso['desfazer']) {
  window.dispatchEvent(new CustomEvent<Aviso>('assessor-aviso', { detail: { texto, desfazer } }))
}
