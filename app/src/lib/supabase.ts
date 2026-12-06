import { createClient } from '@supabase/supabase-js'

// A chave publicável é pública por design; a proteção dos dados é feita pelas regras (RLS) do banco.
const url = import.meta.env.VITE_SUPABASE_URL ?? 'https://duzcyhprzlgjljeytgbf.supabase.co'
const chave = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_xhc9Tzj72XFdEHtpkr076g_C7vpFTmk'

export const supabase = createClient(url, chave, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
})

export const brl = (n: number | null | undefined) =>
  (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
// Valor sem "R$", para listas (o símbolo fica só nos números principais).
export const num = (n: number | null | undefined) =>
  (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
