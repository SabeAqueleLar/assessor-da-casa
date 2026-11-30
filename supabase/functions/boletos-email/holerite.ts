// Linhas do holerite: código, descrição, referência, provento ou desconto, valor.
// Marca o que é padrão CLT (salário, adiantamento, INSS, IRRF, FGTS, vale-transporte) e o que foge disso
// (hora extra, coparticipação, faltas, plano de saúde, pensão, empréstimo...).
import { getDocumentProxy, extractText } from 'npm:unpdf@1'

export type LinhaHolerite = { codigo: string | null; descricao: string; referencia: string | null; tipo: 'provento' | 'desconto'; valor: number; padrao: boolean }
export type Detalhe = { itens: LinhaHolerite[]; total_proventos: number | null; total_descontos: number | null; confere: boolean }

const MOEDA = /^\d{1,3}(?:\.\d{3})*,\d{2}$/
const num = (t: string) => Number(t.replace(/\./g, '').replace(',', '.'))
const r2 = (n: number) => Math.round(n * 100) / 100

// Padrão CLT: o que todo holerite tem. O resto é variável e merece atenção.
export function ehPadraoClt(descricao: string) {
  const d = descricao.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^(desc(onto)?\.?|desc\.)\s+(de\s+)?/, '').trim()
  return /^(salario( base| mensal| normal| contratual)?$|salario\b(?!.*(familia|maternidade|substitui))|horas? normais|dias? (normais|trabalhad)|adiant|inss|i\.?n\.?s\.?s|irrf|i\.?r\.?r\.?f|imposto de renda|ir( retido| fonte| s\/|$)|i\.?r\.? ?s\/|fgts|vale[ -]*transporte|v\.?t\.?( |$)|arredond)/.test(d)
}
// Sem posição das colunas: decide pelo nome.
const pareceDesconto = (d: string) => /inss|irrf|imposto|adiant|desc|vale|plano|sa[uú]de|m[eé]dic|odonto|copart|falta|atraso|pens[aã]o|contribui|sindic|empr[eé]stimo|consignad|seguro|farm[aá]cia|refei|alimenta|mensalidade|d[eé]bito/i.test(d)

function montar(itens: LinhaHolerite[], tp: number | null, td: number | null): Detalhe {
  const sp = r2(itens.filter((i) => i.tipo === 'provento').reduce((s, i) => s + i.valor, 0))
  const sd = r2(itens.filter((i) => i.tipo === 'desconto').reduce((s, i) => s + i.valor, 0))
  const confere = itens.length > 0 && (tp == null || Math.abs(sp - tp) < 0.02) && (td == null || Math.abs(sd - td) < 0.02) && (tp != null || td != null)
  return { itens, total_proventos: tp, total_descontos: td, confere }
}

// 1) Pelas posições na página: o valor pertence à coluna (Proventos/Descontos) cujo cabeçalho está mais perto.
export async function pelaPosicao(pdf: Awaited<ReturnType<typeof getDocumentProxy>>): Promise<Detalhe | null> {
  const page = await pdf.getPage(1)
  const tc = await page.getTextContent()
  type T = { s: string; x: number; y: number; d: number }
  const toks: T[] = []
  for (const it of tc.items as { str?: string; transform?: number[]; width?: number }[]) {
    if (!it.str?.trim() || !it.transform) continue
    // Um pedaço pode juntar várias palavras: separa mantendo uma posição aproximada.
    const partes = it.str.trim().split(/\s+/), larg = (it.width ?? 0) / Math.max(it.str.length, 1)
    let off = it.str.length - it.str.trimStart().length
    for (const p of partes) {
      const i = it.str.indexOf(p, off); off = i + p.length
      toks.push({ s: p, x: it.transform[4] + i * larg, y: it.transform[5], d: it.transform[4] + (i + p.length) * larg })
    }
  }
  const linhas: T[][] = []
  for (const t of [...toks].sort((a, b) => b.y - a.y)) {
    const l = linhas.find((x) => Math.abs(x[0].y - t.y) <= 2.5)
    if (l) l.push(t); else linhas.push([t])
  }
  linhas.forEach((l) => l.sort((a, b) => a.x - b.x))
  const ih = linhas.findIndex((l) => l.some((t) => /^(proventos|vencimentos|cr[eé]ditos)$/i.test(t.s)) && l.some((t) => /^(descontos|d[eé]bitos)$/i.test(t.s)))
  if (ih < 0) return null
  type Col = { x: number; d: number }
  const colunas = (l: T[]) => {
    const achar = (re: RegExp) => { const t = l.find((t) => re.test(t.s)); return t ? { x: t.x, d: t.d } : null }
    return { P: achar(/^(proventos|vencimentos|cr[eé]ditos)$/i), D: achar(/^(descontos|d[eé]bitos)$/i), R: achar(/^(refer|qtde|quant)/i), L: achar(/^l[ií]quido$/i) }
  }
  let cols = colunas(linhas[ih])
  // Coluna mais perto: compara o início e o fim do valor com o início e o fim do cabeçalho (serve para texto alinhado à esquerda ou à direita).
  const coluna = (t: T) => {
    const dist = (c: Col | null) => c ? Math.min(Math.abs(t.x - c.x), Math.abs(t.d - c.d)) : Infinity
    return (Object.entries(cols) as [string, Col | null][]).map(([k, c]) => [k, dist(c)] as [string, number]).sort((a, b) => a[1] - b[1])[0][0]
  }
  const itens: LinhaHolerite[] = []
  let tp: number | null = null, td: number | null = null
  const resto = linhas.slice(ih + 1)
  let k = 0
  for (; k < resto.length; k++) {
    const l = resto[k]
    const texto = l.map((t) => t.s).join(' ')
    // Fim das linhas: total, ou o bloco de bases (INSS, FGTS, IR), que não é provento nem desconto.
    if (/^totais?$/i.test(l[0].s) || /^total\b/i.test(texto) || /base\s*\/\s*outros|^-{3,}/i.test(texto)) break
    if (/l[ií]quido|sal[aá]rio base\s+sal|banco:|ag[eê]ncia/i.test(texto)) continue
    const valores = l.filter((t) => MOEDA.test(t.s)).map((t) => ({ t, c: coluna(t) }))
    const p = valores.filter((v) => v.c === 'P'), d = valores.filter((v) => v.c === 'D')
    if (!p.length && !d.length) continue
    const cod = /^\d{1,5}$/.test(l[0].s) ? l[0] : null
    const refToks = l.filter((t) => t !== cod && cols.R && coluna(t) === 'R' && /\d/.test(t.s) && !/[a-z]{3,}/i.test(t.s))
    const ref = refToks.map((t) => t.s).join(' ') || null
    const nomeToks = l.filter((t) => t !== cod && !valores.some((v) => v.t === t) && !refToks.includes(t))
    const codigo = cod?.s ?? null
    const descricao = nomeToks.map((t) => t.s).join(' ').replace(/\s+%$/, '').trim()
    if (!descricao) continue
    for (const v of [...p.map((x) => ({ ...x, tipo: 'provento' as const })), ...d.map((x) => ({ ...x, tipo: 'desconto' as const }))]) {
      const valor = num(v.t.s)
      if (valor > 0) itens.push({ codigo, descricao, referencia: ref, tipo: v.tipo, valor, padrao: ehPadraoClt(descricao) })
    }
  }
  // Totais: linha "Total"/"TOTAIS"; os valores podem estar na mesma linha ou colados nela (até 4 pt acima ou abaixo),
  // alinhados com o cabeçalho de totais mais próximo acima (ex.: VENCIMENTOS DESCONTOS LÍQUIDO).
  for (let q = k; q < resto.length; q++) {
    const l = resto[q]
    const c = colunas(l)
    if (c.P && c.D) { cols = c; continue }
    if (!(/^totais?$/i.test(l[0].s) || /^total\b/i.test(l.map((t) => t.s).join(' ')))) continue
    const y = l[0].y
    const vals = resto.filter((r) => Math.abs(r[0].y - y) <= 4).flat().filter((t) => MOEDA.test(t.s))
    for (const t of vals) { const cc = coluna(t); if (cc === 'P') tp = num(t.s); else if (cc === 'D') td = num(t.s) }
    break
  }
  return itens.length ? montar(itens, tp, td) : null
}

// 2) Pelo texto corrido: "80 Adiantamento Salarial 40,00 % 2.356,40"; tipo pelo nome; confere com a linha Total.
export function peloTexto(texto: string): Detalhe | null {
  const ls = texto.split('\n')
  const ih = ls.findIndex((l) => /proventos|vencimentos/i.test(l) && /descontos/i.test(l))
  if (ih < 0) return null
  const itens: LinhaHolerite[] = []
  let tp: number | null = null, td: number | null = null
  let fimItens = false
  for (const l of ls.slice(ih + 1)) {
    const t = l.trim()
    const tot = t.match(/^tota(?:l|is)\s+(\d{1,3}(?:\.\d{3})*,\d{2})\s+(\d{1,3}(?:\.\d{3})*,\d{2})/i)
    if (tot) { tp = num(tot[1]); td = num(tot[2]); break }
    if (/^-{3,}|base\s*\/\s*outros/i.test(t)) { fimItens = true; continue }
    if (fimItens) continue
    const m = t.match(/^(\d{1,5})\s+(.+?)\s+(?:([\d.,:]+\s*%?)\s+)?(\d{1,3}(?:\.\d{3})*,\d{2})$/)
    if (!m) continue
    const descricao = m[2].trim()
    itens.push({ codigo: m[1], descricao, referencia: m[3]?.trim() ?? null, tipo: pareceDesconto(descricao) ? 'desconto' : 'provento', valor: num(m[4]), padrao: ehPadraoClt(descricao) })
  }
  if (!itens.length) return null
  // O palpite pelo nome errou? Procura a divisão provento/desconto que bate com a linha Total, mudando o mínimo.
  if (tp != null && td != null && itens.length <= 16 && !montar(itens, tp, td).confere) {
    let melhor: number | null = null, trocas = 99
    for (let mask = 0; mask < 1 << itens.length; mask++) {
      let sp = 0, sd = 0, n = 0
      itens.forEach((it, i) => { const desc = (mask >> i) & 1 ? it.tipo !== 'desconto' : it.tipo === 'desconto'; if ((mask >> i) & 1) n++; if (desc) sd += it.valor; else sp += it.valor })
      if (Math.abs(r2(sp) - tp) < 0.02 && Math.abs(r2(sd) - td) < 0.02 && n < trocas) { melhor = mask; trocas = n }
    }
    if (melhor != null) itens.forEach((it, i) => { if ((melhor! >> i) & 1) it.tipo = it.tipo === 'desconto' ? 'provento' : 'desconto' })
  }
  return montar(itens, tp, td)
}

export async function detalharHolerite(buf: ArrayBuffer, senhas: string[] = []): Promise<Detalhe | null> {
  for (const password of [undefined, ...senhas]) {
    let pdf
    try { pdf = await getDocumentProxy(new Uint8Array(buf.slice(0)), password ? { password } : {}) } catch { continue }
    let pos: Detalhe | null = null
    try { pos = await pelaPosicao(pdf) } catch (e) { console.log('holerite posicao falhou', String(e).slice(0, 120)) }
    if (pos?.confere) return pos
    let txt: Detalhe | null = null
    try {
      const { text } = await extractText(pdf, { mergePages: true })
      txt = peloTexto(Array.isArray(text) ? text.join('\n') : text)
    } catch { /* sem texto */ }
    if (txt?.confere) return txt
    return pos ?? txt
  }
  return null
}

const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
// Frase curta para o chat: o que fugiu do padrão.
export function resumoVariaveis(d: Detalhe | null) {
  if (!d?.itens.length) return ''
  const fora = d.itens.filter((i) => !i.padrao)
  if (!fora.length) return ' Só itens do padrão CLT (salário, INSS, IR, adiantamento...).'
  return ` Fora do padrão CLT: ${fora.map((i) => `${i.tipo === 'provento' ? '+' : '−'} ${i.descricao} ${brl(i.valor)}`).join(' · ')}.`
}
