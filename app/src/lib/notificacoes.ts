import { supabase } from './supabase'

// Chave pública de push (pode ficar no app; a privada fica só no servidor).
const VAPID_PUBLICA = 'BEurUw0PXxvUYfDJ02DBuPB93MrP_-ZdmE7HbDuGgy-g3lvfPxPZoRSoBsxwL3rihrdQBSIH_nE1e8GVZMd238s'

function base64ParaBytes(b64: string) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export function suportaPush() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function estadoPush(): Promise<'ativo' | 'inativo' | 'bloqueado' | 'sem_suporte'> {
  if (!suportaPush()) return 'sem_suporte'
  if (Notification.permission === 'denied') return 'bloqueado'
  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.getSubscription()
  return sub ? 'ativo' : 'inativo'
}

export async function ativarPush(): Promise<string | null> {
  if (!suportaPush()) return 'Este navegador não suporta notificações. No Android, use o Chrome.'
  const perm = await Notification.requestPermission()
  if (perm !== 'granted') return 'Permissão negada. Libere as notificações do app nas configurações do Android.'
  const reg = await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ParaBytes(VAPID_PUBLICA) }))
  const j = sub.toJSON()
  const { error } = await supabase.from('push_inscricoes').upsert({ endpoint: j.endpoint, chaves: j.keys }, { onConflict: 'endpoint' })
  return error ? 'Não foi possível salvar a inscrição.' : null
}

export async function desativarPush() {
  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.getSubscription()
  if (sub) { await supabase.from('push_inscricoes').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe() }
}

export async function enviarTeste(): Promise<{ ok: boolean; detalhe: string }> {
  const { data, error } = await supabase.functions.invoke('avisos', { body: { acao: 'teste' } })
  if (error) return { ok: false, detalhe: 'Falha ao chamar o servidor.' }
  if ((data?.enviados ?? 0) > 0) return { ok: true, detalhe: '' }
  const f = data?.falhas?.[0]
  return { ok: false, detalhe: f ? `Serviço de push respondeu ${f.status ?? 'erro'}: ${f.corpo}` : 'Nenhuma inscrição deste celular no servidor. Toque em Desativar e ative de novo.' }
}

// "Visto" do relatório semanal: vale a partir do domingo às 19h (horário de São Paulo).
export async function marcarRelatorioVisto() {
  const sp = new Date(Date.now() - 3 * 3600e3)
  const dom = new Date(sp); dom.setUTCDate(sp.getUTCDate() - sp.getUTCDay())
  const referencia = dom.toISOString().slice(0, 10)
  const liberado = sp.getUTCDay() !== 0 || sp.getUTCHours() >= 19
  if (!liberado) return
  await supabase.from('relatorio_vistos').upsert({ referencia }, { onConflict: 'referencia,user_id', ignoreDuplicates: true })
}
