// Lê a data (e o valor) do comprovante de pagamento, aqui no aparelho:
// PDF pelo texto do arquivo; foto/print por reconhecimento de texto (Tesseract, arquivos em /ocr, sem enviar a lugar nenhum).

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

async function textoDoPdf(arq: Blob) {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(await arq.arrayBuffer()))
  const { text } = await extractText(pdf, { mergePages: true })
  return Array.isArray(text) ? text.join('\n') : text
}

async function textoDaImagem(arq: Blob) {
  const { createWorker } = await import('tesseract.js')
  const w = await createWorker('por', 1, { workerPath: '/ocr/worker.min.js', corePath: '/ocr', langPath: '/ocr', workerBlobURL: false })
  try { return (await w.recognize(arq)).data.text } finally { await w.terminate() }
}

export async function textoDoComprovante(arq: Blob) {
  const pdf = arq.type === 'application/pdf' || (arq as File).name?.toLowerCase().endsWith('.pdf')
  return pdf ? textoDoPdf(arq) : textoDaImagem(arq)
}

const iso = (d: number, m: number, a: number) => `${a < 100 ? 2000 + a : a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

// Data do pagamento: datas do texto, sem as linhas de vencimento; prefere as perto de "pagamento", "pago em", "realizado"...
export function dataDoPagamento(texto: string, hoje = new Date()): string | null {
  const limite = new Date(hoje); limite.setDate(limite.getDate() + 1)
  const antigo = new Date(hoje); antigo.setDate(antigo.getDate() - 400)
  const cands: { data: string; nota: number; pos: number }[] = []
  const linhas = texto.split('\n')
  linhas.forEach((l, i) => {
    const baixa = l.toLowerCase()
    if (/venc/.test(baixa)) return
    const vizinhas = `${linhas[i - 1] ?? ''} ${l}`.toLowerCase()
    const nota = /pag(o|amento|ou)|realizad|efetuad|transa|transfer|d[eé]bito|comprovante|data|hor[aá]rio|em\s*:?\s*\d/.test(vizinhas) ? 2 : 0
    const achar = (data: string | null) => {
      if (!data) return
      const dt = new Date(`${data}T12:00:00`)
      if (isNaN(dt.getTime()) || dt > limite || dt < antigo) return
      cands.push({ data, nota, pos: i })
    }
    for (const m of l.matchAll(/\b(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4}|\d{2})\b/g)) {
      const d = Number(m[1]), mm = Number(m[2]), a = Number(m[3])
      if (d >= 1 && d <= 31 && mm >= 1 && mm <= 12) achar(iso(d, mm, a))
    }
    for (const m of baixa.normalize('NFD').replace(/[̀-ͯ]/g, '').matchAll(/\b(\d{1,2})\s*(?:de\s+)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\s*(?:de\s+)?(\d{4})\b/g)) {
      achar(iso(Number(m[1]), MESES.indexOf(m[2]) + 1, Number(m[3])))
    }
  })
  if (!cands.length) return null
  cands.sort((a, b) => b.nota - a.nota || a.pos - b.pos)
  return cands[0].data
}

// Valor: "Valor", "Valor pago", "Total" seguido de R$ x,xx.
export function valorDoComprovante(texto: string): number | null {
  const plano = texto.replace(/\s+/g, ' ')
  const m = plano.match(/(valor(?: pago| total| do pagamento| da transfer[eê]ncia)?|total)[^0-9]{0,25}R?\$?\s*(\d{1,3}(?:\.\d{3})*,\d{2})/i)
  const r = m ?? plano.match(/()R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/)
  return r ? Number(r[2].replace(/\./g, '').replace(',', '.')) : null
}

export async function lerComprovante(arq: Blob) {
  const texto = await textoDoComprovante(arq)
  return { data: dataDoPagamento(texto), valor: valorDoComprovante(texto) }
}
