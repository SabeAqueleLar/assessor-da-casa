import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fmtDataHora } from '../lib/dados'

type Aviso = { id: number; titulo: string | null; corpo: string | null; url: string | null; em: string; lido_em: string | null }

// Sininho com contador de não lidas e a central com o histórico dos últimos 30 dias.
export default function Central({ onIr }: { onIr: (aba: string) => void }) {
  const [aberta, setAberta] = useState(false)
  const [avisos, setAvisos] = useState<Aviso[]>([])

  const carregar = useCallback(async () => {
    const desde = new Date(Date.now() - 30 * 864e5).toISOString()
    const { data } = await supabase.from('avisos_enviados').select('id,titulo,corpo,url,em,lido_em')
      .not('titulo', 'is', null).gte('em', desde).order('em', { ascending: false }).limit(60)
    setAvisos((data ?? []) as Aviso[])
  }, [])

  useEffect(() => {
    carregar()
    const vis = () => { if (document.visibilityState === 'visible') carregar() }
    document.addEventListener('visibilitychange', vis)
    const t = setInterval(carregar, 5 * 60 * 1000)
    return () => { document.removeEventListener('visibilitychange', vis); clearInterval(t) }
  }, [carregar])

  const naoLidas = avisos.filter((a) => !a.lido_em).length

  async function marcarTodas() {
    const ids = avisos.filter((a) => !a.lido_em).map((a) => a.id)
    if (ids.length) await supabase.from('avisos_enviados').update({ lido_em: new Date().toISOString() }).in('id', ids)
    carregar()
  }

  async function abrir(a: Aviso) {
    if (!a.lido_em) await supabase.from('avisos_enviados').update({ lido_em: new Date().toISOString() }).eq('id', a.id)
    const aba = new URLSearchParams((a.url ?? '/').split('?')[1] ?? '').get('aba')
    setAberta(false); carregar()
    if (aba) onIr(aba)
  }

  return (
    <>
      <button className="sino" onClick={() => { setAberta(true); carregar() }} aria-label={naoLidas ? `${naoLidas} notificações não lidas` : 'Notificações'}>
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-1.7 1.7A1 1 0 0 0 4 19.4h16a1 1 0 0 0 .7-1.7Z" /></svg>
        {naoLidas > 0 && <span className="contador">{naoLidas > 9 ? '9+' : naoLidas}</span>}
      </button>
      {aberta && (
        <div className="painel-fundo" onClick={() => setAberta(false)}>
          <section className="painel" role="dialog" aria-label="Central de notificações" onClick={(e) => e.stopPropagation()}>
            <div className="cab">
              <h2>Notificações</h2>
              <div className="linha">
                {naoLidas > 0 && <button className="link" onClick={marcarTodas}>Marcar todas como lidas</button>}
                <button className="sec" onClick={() => setAberta(false)} aria-label="Fechar">✕</button>
              </div>
            </div>
            <ul className="avisos">
              {avisos.map((a) => (
                <li key={a.id} className={a.lido_em ? '' : 'nova'} onClick={() => abrir(a)}>
                  <strong>{a.titulo}</strong>
                  {a.corpo && <span>{a.corpo}</span>}
                  <small className="mut">{fmtDataHora(a.em)}</small>
                </li>
              ))}
              {!avisos.length && <li className="mut vazio">Nenhuma notificação nos últimos 30 dias.</li>}
            </ul>
          </section>
        </div>
      )}
    </>
  )
}
