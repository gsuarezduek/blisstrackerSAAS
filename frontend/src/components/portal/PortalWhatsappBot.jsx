import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Card, ErrorState, Icon, PrimaryButton, SecondaryButton, SkeletonList, useToast } from './portalUi'
import { portalWhatsappApi, errorMessage } from './portalWhatsappApi'

// Bot de WhatsApp desde el portal del cliente (Fase 6 de "WhatsApp por
// proyecto"): el cliente le enseña cómo es su negocio (personalidad, ejemplos,
// palabras, mensaje de derivación, horario y documentos) y lo prueba. Prenderlo
// o pausarlo, el modelo y el tope de gasto los maneja la agencia: se muestran
// en lectura. Cada cambio avisa en el chat del proyecto.

const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']

const linesToList = text => text.split('\n').map(s => s.trim()).filter(Boolean)

function Field({ label, hint, htmlFor, children }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="block text-sm font-semibold text-gray-800">{label}</label>
      {hint && <p className="text-xs text-gray-500 mb-1.5">{hint}</p>}
      {children}
    </div>
  )
}

const inputClass = 'w-full text-sm rounded-xl border border-gray-300 px-3 py-2'

function toForm(bot) {
  return {
    prompt: bot.prompt || '',
    examples: (bot.examples || []).map(e => ({ ...e })),
    blockedWords: (bot.blockedWords || []).join('\n'),
    escalationWords: (bot.escalationWords || []).join('\n'),
    handoffMessage: bot.handoffMessage || '',
    scheduleMode: bot.scheduleMode || 'always',
    schedule: (bot.schedule || []).map(r => ({ ...r })),
    outOfHoursMessage: bot.outOfHoursMessage || '',
  }
}

function toBody(form) {
  return {
    prompt: form.prompt,
    examples: form.examples.filter(e => e.question.trim() && e.answer.trim()),
    blockedWords: linesToList(form.blockedWords),
    escalationWords: linesToList(form.escalationWords),
    handoffMessage: form.handoffMessage,
    scheduleMode: form.scheduleMode,
    schedule: form.schedule,
    outOfHoursMessage: form.outOfHoursMessage || null,
  }
}

function Documents({ api }) {
  const toast = useToast()
  const [docs, setDocs] = useState(null)
  const [uploading, setUploading] = useState(false)
  const inputRef = useRef(null)

  const load = useCallback(() => api.get('/bot/documents').then(setDocs).catch(() => setDocs([])), [api])
  useEffect(() => { load() }, [load])

  async function upload(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploading(true)
    try {
      await api.upload('/bot/documents', file)
      toast('Documento cargado')
      await load()
    } catch (err) {
      toast(errorMessage(err, 'No se pudo subir el documento'), 'warning')
    } finally { setUploading(false) }
  }

  async function remove(doc) {
    if (!window.confirm(`¿Sacar «${doc.fileName}» de lo que sabe el bot?`)) return
    try {
      await api.del(`/bot/documents/${doc.id}`)
      await load()
    } catch (err) {
      toast(errorMessage(err, 'No se pudo borrar el documento'), 'warning')
    }
  }

  return (
    <Card className="p-4 sm:p-6 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">Documentos</h3>
          <p className="text-xs text-gray-500">Listas de precios, preguntas frecuentes, políticas: el bot saca de acá lo que responde (PDF, DOCX o TXT).</p>
        </div>
        <SecondaryButton disabled={uploading} onClick={() => inputRef.current?.click()} className="shrink-0">
          {uploading ? 'Subiendo…' : 'Subir'}
        </SecondaryButton>
        <input ref={inputRef} type="file" accept=".pdf,.docx,.txt" className="hidden" onChange={upload} aria-label="Subir documento" />
      </div>
      {docs === null ? <SkeletonList rows={2} /> : docs.length === 0 ? (
        <p className="text-sm text-gray-500">Todavía no hay documentos.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {docs.map(d => (
            <li key={d.id} className="flex items-center gap-2 py-2 text-sm">
              <Icon name="file" className="w-4 h-4 text-gray-400 shrink-0" />
              <span className="flex-1 truncate text-gray-800">{d.fileName}</span>
              {d.status === 'error' && <span className="text-xs text-red-600">No se pudo leer</span>}
              <button type="button" onClick={() => remove(d)} className="text-xs text-red-600 hover:text-red-800">Sacar</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Playground({ api, form, brandPrimary, testsPerDay }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')

  async function send(e) {
    e.preventDefault()
    if (!text.trim() || running) return
    const next = [...messages, { role: 'cliente', text: text.trim() }]
    setMessages(next); setText(''); setRunning(true); setError('')
    try {
      const body = toBody(form)
      const res = await api.post('/bot/test', {
        messages: next.map(({ role, text: t }) => ({ role, text: t })),
        config: { prompt: body.prompt, examples: body.examples, blockedWords: body.blockedWords, escalationWords: body.escalationWords, handoffMessage: body.handoffMessage },
      })
      setMessages([...next, { role: 'bot', text: res.replyText, escalate: res.escalate, reason: res.reason }])
    } catch (err) {
      setError(errorMessage(err, 'No se pudo probar el bot'))
      setMessages(messages)
    } finally { setRunning(false) }
  }

  return (
    <Card className="p-4 sm:p-6 space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-gray-900">Probalo</h3>
        <p className="text-xs text-gray-500">Escribí como si fueras un cliente. Usa lo que tenés en el formulario, aunque no lo hayas guardado. No se manda nada por WhatsApp. Hasta {testsPerDay} pruebas por día.</p>
      </div>
      <div className="rounded-xl bg-[#f4f1ec] p-3 space-y-2 min-h-[8rem] max-h-80 overflow-y-auto">
        {messages.length === 0 && <p className="text-xs text-gray-500 text-center py-6">Ej.: «¿Hacen envíos a domicilio?»</p>}
        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'bot' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.role === 'bot' ? 'bg-emerald-50' : 'bg-white border border-gray-100'}`}>
              <p className="whitespace-pre-wrap">{m.text}</p>
              {m.escalate && <p className="text-[11px] text-amber-700 mt-1">Acá le pasaría la conversación a una persona{m.reason ? `: ${m.reason}` : ''}.</p>}
            </div>
          </div>
        ))}
        {running && <p className="text-xs text-gray-500 text-right">El bot está escribiendo…</p>}
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <form onSubmit={send} className="flex gap-2">
        <input value={text} onChange={e => setText(e.target.value)} placeholder="Mensaje de prueba" aria-label="Mensaje de prueba" className={inputClass} />
        <PrimaryButton brandPrimary={brandPrimary} type="submit" disabled={running || !text.trim()}>Probar</PrimaryButton>
        {messages.length > 0 && <SecondaryButton onClick={() => { setMessages([]); setError('') }}>Empezar de nuevo</SecondaryButton>}
      </form>
    </Card>
  )
}

export default function PortalWhatsappBot({ slug, token, requireReauth, brandPrimary }) {
  const api = useMemo(() => portalWhatsappApi(slug, token, requireReauth), [slug, token, requireReauth])
  const toast = useToast()
  const [bot, setBot] = useState(null)
  const [form, setForm] = useState(null)
  const [usage, setUsage] = useState(null)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const load = useCallback(() => {
    setError(null)
    return Promise.all([api.get('/bot'), api.get('/bot/usage').catch(() => null)])
      .then(([b, u]) => { setBot(b); setForm(toForm(b)); setUsage(u) })
      .catch(err => setError(errorMessage(err, 'No se pudo cargar el bot')))
  }, [api])
  useEffect(() => { load() }, [load])

  const set = (key, value) => setForm(f => ({ ...f, [key]: value }))

  async function save() {
    setSaving(true); setSaveError('')
    try {
      const b = await api.put('/bot', toBody(form))
      setBot(b); setForm(toForm(b))
      toast('Cambios guardados. Le avisamos a la agencia.')
    } catch (err) {
      setSaveError(errorMessage(err, 'No se pudieron guardar los cambios'))
    } finally { setSaving(false) }
  }

  if (error) return <Card><ErrorState message={error} onRetry={load} /></Card>
  if (!form) return <Card className="p-4"><SkeletonList rows={4} /></Card>

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-6">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <span><span className="text-gray-500">Estado: </span><strong>{bot.enabled ? 'Respondiendo' : 'En pausa'}</strong></span>
          <span><span className="text-gray-500">Modelo: </span>{bot.modelName}</span>
          {usage && (
            <span>
              <span className="text-gray-500">Gasto de este mes: </span>
              USD {Number(usage.costUsd || 0).toFixed(2)}{bot.monthlyCostCapUsd != null ? ` de USD ${bot.monthlyCostCapUsd}` : ''}
            </span>
          )}
        </div>
        <p className="text-xs text-gray-400 mt-2">Prenderlo o pausarlo, el modelo y el tope de gasto los maneja la agencia.</p>
      </Card>

      <Card className="p-4 sm:p-6 space-y-5">
        <Field label="Cómo es tu negocio y cómo tiene que hablar" hint="Qué vendés, a quién, el tono, qué puede contestar y qué no." htmlFor="wa-bot-prompt">
          <textarea id="wa-bot-prompt" rows={8} value={form.prompt} onChange={e => set('prompt', e.target.value)} className={inputClass} />
        </Field>

        <Field label="Ejemplos de respuestas" hint="Preguntas típicas y cómo te gustaría que las conteste (hasta 20).">
          <div className="space-y-2">
            {form.examples.map((ex, i) => (
              <div key={i} className="grid sm:grid-cols-[1fr_1fr_auto] gap-2">
                <input value={ex.question} maxLength={500} placeholder="Pregunta" aria-label={`Pregunta ${i + 1}`}
                  onChange={e => set('examples', form.examples.map((x, j) => j === i ? { ...x, question: e.target.value } : x))} className={inputClass} />
                <input value={ex.answer} maxLength={500} placeholder="Respuesta" aria-label={`Respuesta ${i + 1}`}
                  onChange={e => set('examples', form.examples.map((x, j) => j === i ? { ...x, answer: e.target.value } : x))} className={inputClass} />
                <button type="button" onClick={() => set('examples', form.examples.filter((_, j) => j !== i))} className="text-xs text-red-600 px-2" aria-label={`Sacar ejemplo ${i + 1}`}>Sacar</button>
              </div>
            ))}
            {form.examples.length < 20 && (
              <SecondaryButton className="!py-1.5 text-xs" onClick={() => set('examples', [...form.examples, { question: '', answer: '' }])}>+ Agregar ejemplo</SecondaryButton>
            )}
          </div>
        </Field>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Temas que no toca" hint="Uno por línea." htmlFor="wa-bot-blocked">
            <textarea id="wa-bot-blocked" rows={4} value={form.blockedWords} onChange={e => set('blockedWords', e.target.value)} className={inputClass} />
          </Field>
          <Field label="Cuándo pasarle a una persona" hint="Palabras que, si aparecen, hacen que el bot derive. Una por línea." htmlFor="wa-bot-escalation">
            <textarea id="wa-bot-escalation" rows={4} value={form.escalationWords} onChange={e => set('escalationWords', e.target.value)} className={inputClass} />
          </Field>
        </div>

        <Field label="Qué dice al pasarle a una persona" htmlFor="wa-bot-handoff">
          <input id="wa-bot-handoff" maxLength={500} value={form.handoffMessage} onChange={e => set('handoffMessage', e.target.value)} className={inputClass} />
        </Field>

        <Field label="Horario de atención">
          <div className="space-y-2">
            <select value={form.scheduleMode} onChange={e => set('scheduleMode', e.target.value)} className={inputClass} aria-label="Modo de horario">
              <option value="always">Responde siempre</option>
              <option value="hours">Solo en horario</option>
            </select>
            {form.scheduleMode === 'hours' && (
              <>
                {form.schedule.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <select value={r.day} onChange={e => set('schedule', form.schedule.map((x, j) => j === i ? { ...x, day: Number(e.target.value) } : x))} className="text-sm rounded-xl border border-gray-300 px-2 py-1.5" aria-label="Día">
                      {DAYS.map((d, n) => <option key={n} value={n}>{d}</option>)}
                    </select>
                    <input type="time" value={r.from} onChange={e => set('schedule', form.schedule.map((x, j) => j === i ? { ...x, from: e.target.value } : x))} className="text-sm rounded-xl border border-gray-300 px-2 py-1.5" aria-label="Desde" />
                    <span className="text-sm text-gray-500">a</span>
                    <input type="time" value={r.to === '24:00' ? '23:59' : r.to} onChange={e => set('schedule', form.schedule.map((x, j) => j === i ? { ...x, to: e.target.value } : x))} className="text-sm rounded-xl border border-gray-300 px-2 py-1.5" aria-label="Hasta" />
                    <button type="button" onClick={() => set('schedule', form.schedule.filter((_, j) => j !== i))} className="text-xs text-red-600">Sacar</button>
                  </div>
                ))}
                <SecondaryButton className="!py-1.5 text-xs" onClick={() => set('schedule', [...form.schedule, { day: 1, from: '09:00', to: '18:00' }])}>+ Agregar franja</SecondaryButton>
                <Field label="Qué contesta fuera de horario" hint="Vacío = no contesta." htmlFor="wa-bot-ooh">
                  <input id="wa-bot-ooh" maxLength={500} value={form.outOfHoursMessage} onChange={e => set('outOfHoursMessage', e.target.value)} className={inputClass} />
                </Field>
              </>
            )}
          </div>
        </Field>

        {saveError && <p className="text-sm text-red-600">{saveError}</p>}
        <div className="flex gap-2 justify-end">
          <SecondaryButton onClick={() => { setForm(toForm(bot)); setSaveError('') }} disabled={saving}>Descartar</SecondaryButton>
          <PrimaryButton brandPrimary={brandPrimary} onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar cambios'}</PrimaryButton>
        </div>
      </Card>

      <Documents api={api} />
      <Playground api={api} form={form} brandPrimary={brandPrimary} testsPerDay={bot.testsPerDay} />
    </div>
  )
}
