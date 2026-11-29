// Função de IA do Assessor da Casa.
// - Só membros do lar podem chamar.
// - Sem ANTHROPIC_API_KEY configurada, responde { ativa: false } e o app segue no modo manual.
// - Respeita o limite mensal (config.ia_limite_mensal_usd) somando a tabela ia_uso.
import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Preços em US$ por milhão de tokens (Claude Platform, nov/2026).
const PRECOS: Record<string, { in: number; out: number }> = {
  'claude-haiku-5-5': { in: 0.10, out: 0.50 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const servico = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const usuario = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: membro } = await usuario.rpc('is_membro')
    if (!membro) return json({ erro: 'sem_acesso' }, 403)
    const { data: auth } = await usuario.auth.getUser()

    const chave = Deno.env.get('ANTHROPIC_API_KEY')
    const corpo = await req.json().catch(() => ({}))

    // Gasto do mês x limite
    const inicioMes = new Date(); inicioMes.setUTCDate(1); inicioMes.setUTCHours(0, 0, 0, 0)
    const { data: usos } = await servico.from('ia_uso').select('custo_usd').gte('em', inicioMes.toISOString())
    const gasto = (usos ?? []).reduce((s, u) => s + Number(u.custo_usd), 0)
    const { data: cfg } = await servico.from('config').select('valor').eq('chave', 'ia_limite_mensal_usd').maybeSingle()
    const limite = Number(cfg?.valor ?? 2)
    const dentroDoLimite = gasto < limite

    if (corpo.acao === 'status') return json({ ativa: !!chave && dentroDoLimite, configurada: !!chave, gasto_usd: gasto, limite_usd: limite })
    if (!chave) return json({ erro: 'sem_chave' })
    if (!dentroDoLimite) return json({ erro: 'limite_atingido', gasto_usd: gasto, limite_usd: limite })

    if (corpo.acao === 'interpretar') {
      const texto = String(corpo.texto ?? '').slice(0, 1500)
      // Anexo opcional: print, foto de comprovante ou PDF (até ~4 MB em base64).
      const arq = corpo.arquivo as { tipo?: string; base64?: string } | undefined
      const tiposImg = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
      let bloco: Record<string, unknown> | null = null
      if (arq?.base64 && arq.base64.length < 5_500_000) {
        if (arq.tipo === 'application/pdf') bloco = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: arq.base64 } }
        else if (tiposImg.includes(String(arq.tipo))) bloco = { type: 'image', source: { type: 'base64', media_type: arq.tipo, data: arq.base64 } }
      }
      if (!texto.trim() && !bloco) return json({ erro: 'vazio' }, 400)
      const categorias: string[] = Array.isArray(corpo.categorias) ? corpo.categorias.slice(0, 80).map(String) : []
      const hoje = String(corpo.hoje ?? new Date().toISOString().slice(0, 10))
      const prompt = `Você organiza o orçamento de uma família brasileira. Hoje é ${hoje}.
Transforme a mensagem${bloco ? ' e o comprovante/print anexo' : ''} em UM lançamento financeiro e responda só com JSON, sem texto fora dele:
{"tipo":"despesa|receita|transferencia","descricao":"curta","estabelecimento":"nome do lugar ou favorecido ou null","valor":number|null,"data":"AAAA-MM-DD","categoria":"uma das categorias ou null","origem":"pix|debito|cartao|dinheiro|boleto|outro|null","duvida":true|false,"eh_holerite":true|false,"holerite":null|{"funcionario":"nome","valor_liquido":number,"competencia":"AAAA-MM","data_pagamento":"AAAA-MM-DD|null","itens":[{"descricao":"texto","tipo":"acrescimo|desconto","valor":number}]}}
Categorias permitidas: ${categorias.join('; ')}.
Se o anexo for um holerite/contracheque: "eh_holerite" = true, "tipo" = "receita", "valor" = líquido a receber, e preencha "holerite" (competência = mês de referência; em "itens" só as verbas que variam de um mês para outro, como hora extra, adicionais, coparticipação de plano de saúde, faltas, vale; não inclua salário-base, INSS nem IRRF). Senão, "eh_holerite" = false e "holerite" = null.
Regras: no comprovante, use o valor total pago, a data da transação e o nome do recebedor como estabelecimento; a mensagem do usuário prevalece se contradizer o anexo. Datas relativas ("ontem", "dia 10") a partir de hoje; sem data, hoje. Valor em reais com ponto decimal. "duvida" = true se a categoria for incerta (ex.: loja que vende de tudo).
Mensagem: """${texto || '(sem texto, só o anexo)'}"""`
      const modelo = 'claude-haiku-5-5'
      // Reserva o gasto antes de chamar a IA (trava única no banco: chamadas em paralelo não furam o limite).
      const estimativa = bloco ? 0.03 : 0.002
      const { data: reserva } = await servico.rpc('reservar_ia', { estimativa, uid: auth.user?.id ?? null, finalidade: bloco ? 'interpretar_anexo' : 'interpretar' })
      if (!reserva) return json({ erro: 'limite_atingido', gasto_usd: gasto, limite_usd: limite })
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': chave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: modelo, max_tokens: 800, messages: [{ role: 'user', content: bloco ? [bloco, { type: 'text', text: prompt }] : prompt }] }),
      })
      if (!r.ok) {
        await servico.from('ia_uso').update({ modelo, custo_usd: 0 }).eq('id', reserva)
        return json({ erro: 'falha_ia', status: r.status })
      }
      const resp = await r.json()
      const tin = resp.usage?.input_tokens ?? 0, tout = resp.usage?.output_tokens ?? 0
      const p = PRECOS[modelo]
      await servico.from('ia_uso').update({
        modelo, tokens_entrada: tin, tokens_saida: tout, custo_usd: (tin * p.in + tout * p.out) / 1e6,
      }).eq('id', reserva)
      const textoResp: string = resp.content?.map((c: { text?: string }) => c.text ?? '').join('') ?? ''
      const ini = textoResp.indexOf('{'), fim = textoResp.lastIndexOf('}')
      if (ini < 0 || fim < 0) return json({ erro: 'resposta_invalida' })
      const res = JSON.parse(textoResp.slice(ini, fim + 1))
      if (res.categoria && !categorias.includes(res.categoria)) { res.categoria = null; res.duvida = true }
      return json({ resultado: res })
    }

    return json({ erro: 'acao_desconhecida' }, 400)
  } catch (e) {
    console.error('ia falhou', e)
    return json({ erro: 'falha' }, 500)
  }
})
