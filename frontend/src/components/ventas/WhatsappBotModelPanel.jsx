import { useState, useEffect, useMemo } from 'react'
import api from '../../api/client'
import useWorkspaceToday from '../../hooks/useWorkspaceToday'
import { useWhatsappScope } from '../../context/WhatsappScopeContext'

// Pestaña "Modelo y costo" del bot de WhatsApp: qué modelo de IA responde, lo
// que cuesta cada uno (entrada y salida por separado) y lo que se gastó en el
// mes, en IA y en mensajes de Meta. El modelo elegido es estado del formulario:
// se guarda con "Guardar", como el resto de la config, y el playground ya lo usa.

const MONTHS_BACK = 6

export function fmtUsd(n) {
  const v = Number(n) || 0
  const digits = v > 0 && v < 0.01 ? 4 : 2
  return `USD ${v.toLocaleString('es-AR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

export function fmtTokens(n) {
  return (Number(n) || 0).toLocaleString('es-AR')
}

// Línea de consumo de una respuesta del playground (o de varias llamadas, si
// hubo reintento).
export function usageLine(usage) {
  if (!usage) return null
  const parts = [`${fmtTokens(usage.inputTokens)} entrada`]
  if (usage.cacheReadTokens) parts.push(`${fmtTokens(usage.cacheReadTokens)} caché`)
  parts.push(`${fmtTokens(usage.outputTokens)} salida`)
  parts.push(fmtUsd(usage.costUsd))
  if (usage.calls > 1) parts.push(`${usage.calls} llamadas`)
  return parts.join(' · ')
}

function monthOptions(today) {
  const [y, m] = today.slice(0, 7).split('-').map(Number)
  return Array.from({ length: MONTHS_BACK }, (_, i) => {
    const d = new Date(y, m - 1 - i, 1)
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    return { value, label: d.toLocaleDateString('es-AR', { month: 'long', year: 'numeric' }) }
  })
}

function profileNote(profile) {
  if (!profile) return null
  const base = `${fmtTokens(profile.inputTokens)} tokens de entrada, ${fmtTokens(profile.cacheReadTokens)} leídos de la caché y ${fmtTokens(profile.outputTokens)} de salida por respuesta`
  if (profile.source === 'real') return `Estimado con el promedio de las últimas ${fmtTokens(profile.sampleSize)} respuestas reales del bot (30 días): ${base}.`
  if (profile.source === 'test') return `Estimado con el promedio de ${fmtTokens(profile.sampleSize)} pruebas del playground (todavía no hay respuestas reales): ${base}.`
  return `Estimado con una respuesta típica, porque este bot todavía no tiene datos propios: ${base}.`
}

function ModelCard({ model, selected, saved, onSelect }) {
  const p = model.prices
  return (
    <button
      type="button"
      onClick={() => onSelect(model.key)}
      aria-pressed={selected}
      className={`text-left rounded-xl border px-4 py-3 transition-colors ${selected
        ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20 ring-1 ring-primary-500'
        : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600 bg-white dark:bg-gray-800'}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-gray-900 dark:text-white">{model.name}</span>
        {saved && <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400">Guardado</span>}
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{model.description}</p>
      <p className="text-xs text-gray-600 dark:text-gray-300 mt-2">
        Entrada {fmtUsd(p.input)} · Salida {fmtUsd(p.output)} · Caché {fmtUsd(p.cacheRead)}
        <span className="text-gray-400 dark:text-gray-500"> por millón de tokens</span>
      </p>
      <p className="text-sm font-medium text-gray-800 dark:text-gray-100 mt-1">≈ {fmtUsd(model.costPer1000Usd)} cada 1.000 respuestas</p>
      {model.thinks && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
          Piensa antes de responder y ese razonamiento se cobra como salida: el costo real puede ser bastante mayor.
        </p>
      )}
    </button>
  )
}

const TOKEN_ROWS = [
  { key: 'inputTokens',      cost: 'input',      label: 'Entrada' },
  { key: 'cacheWriteTokens', cost: 'cacheWrite', label: 'Caché (escritura)' },
  { key: 'cacheReadTokens',  cost: 'cacheRead',  label: 'Caché (lectura)' },
  { key: 'outputTokens',     cost: 'output',     label: 'Salida' },
]

const SERVICE_LABEL = {
  whatsapp_bot:          'Respuestas a clientes',
  whatsapp_bot_test:     'Pruebas del playground',
  whatsapp_bot_document: 'Resumen de documentos',
}

// Suma las cuentas (números) de la estimación de Meta.
function metaTotals(meta) {
  const t = { serviceDelivered: 0, serviceFree: 0, serviceBillable: 0, templatesDelivered: 0, templatesBillable: 0, withoutCategory: 0 }
  for (const a of meta?.accounts || []) {
    t.serviceDelivered += a.service.delivered
    t.serviceFree += a.service.freeTier + a.service.freeWindow
    t.serviceBillable += a.service.billable
    for (const c of Object.values(a.templates)) {
      t.templatesDelivered += c.delivered
      t.templatesBillable += c.billable
    }
    t.withoutCategory += a.templatesWithoutCategory
  }
  return t
}

// Tope mensual de tokens del workspace (todo el workspace, no solo el bot): el
// bot deja de responder si se pasa. Solo viene para el mes en curso.
function BudgetLine({ budget }) {
  if (!budget) return null
  if (!budget.limit) return <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">Tope mensual de IA del workspace: sin límite.</p>
  const tone = budget.status === 'ok' ? 'text-gray-500 dark:text-gray-400' : 'text-amber-600 dark:text-amber-400'
  return (
    <p className={`text-xs mt-2 ${tone}`}>
      Tope mensual de IA del workspace: {fmtTokens(budget.used)} de {fmtTokens(budget.limit)} tokens ({budget.pct}%), sumando todo lo que usa IA, no solo el bot.
      {budget.exceeded ? ' Se alcanzó el tope: el bot no responde hasta el mes que viene o hasta que se amplíe.' : ''}
    </p>
  )
}

function UsageSection({ usage }) {
  const { ai, meta, budget } = usage
  const m = metaTotals(meta)
  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-gray-50 dark:bg-gray-900/30 border border-gray-200 dark:border-gray-700 px-4 py-3">
        <p className="text-sm font-semibold text-gray-900 dark:text-white">
          IA {fmtUsd(ai.cost.total)} · Meta ≈ {fmtUsd(meta.totalUsd)}
        </p>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Total del mes ≈ {fmtUsd(ai.cost.total + meta.totalUsd)}</p>
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">IA</h4>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-gray-400 dark:text-gray-500">
              <th className="text-left font-medium pb-1">Tokens</th>
              <th className="text-right font-medium pb-1">Cantidad</th>
              <th className="text-right font-medium pb-1">Costo</th>
            </tr>
          </thead>
          <tbody className="text-gray-700 dark:text-gray-200">
            {TOKEN_ROWS.map(r => (
              <tr key={r.key}>
                <td className="py-0.5">{r.label}</td>
                <td className="py-0.5 text-right tabular-nums">{fmtTokens(ai.tokens[r.key])}</td>
                <td className="py-0.5 text-right tabular-nums">{fmtUsd(ai.cost[r.cost])}</td>
              </tr>
            ))}
            <tr className="border-t border-gray-200 dark:border-gray-700 font-medium">
              <td className="pt-1">Total</td>
              <td />
              <td className="pt-1 text-right tabular-nums">{fmtUsd(ai.cost.total)}</td>
            </tr>
          </tbody>
        </table>
        <div className="mt-2 space-y-0.5">
          {Object.entries(ai.byService || {}).filter(([, s]) => s.calls > 0).map(([service, s]) => (
            <p key={service} className="text-xs text-gray-500 dark:text-gray-400">
              {SERVICE_LABEL[service] || service}: {fmtTokens(s.calls)} llamadas · {fmtUsd(s.costUsd)}
            </p>
          ))}
        </div>
        <BudgetLine budget={budget} />
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-2">Meta (estimado)</h4>
        {!meta.ratesConfigured && (
          <p className="text-xs text-amber-600 dark:text-amber-400 mb-2">
            Las tarifas de Meta todavía no están cargadas, así que se muestra el volumen sin costo.
          </p>
        )}
        <p className="text-sm text-gray-700 dark:text-gray-200">
          Mensajes de servicio entregados: {fmtTokens(m.serviceDelivered)} ({fmtTokens(m.serviceFree)} gratis, {fmtTokens(m.serviceBillable)} se cobran)
        </p>
        <p className="text-sm text-gray-700 dark:text-gray-200">
          Plantillas entregadas: {fmtTokens(m.templatesDelivered)} ({fmtTokens(m.templatesBillable)} se cobran)
        </p>
        {m.withoutCategory > 0 && (
          <p className="text-xs text-gray-500 dark:text-gray-400">{fmtTokens(m.withoutCategory)} plantillas sin categoría se cotizaron como marketing.</p>
        )}
        <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2">
          Estimación propia a partir de los mensajes entregados: cada número tiene {fmtTokens(meta.freeServiceMessages)} mensajes de servicio
          gratis por mes y lo enviado en la ventana de un anuncio de click a WhatsApp no se cobra. La factura la hace Meta y puede diferir.
          {meta.ratesDate ? ` Tarifas al ${meta.ratesDate}.` : ''}
        </p>
      </div>
    </div>
  )
}

export default function WhatsappBotModelPanel({ model, savedModel, onChange }) {
  const { basePath } = useWhatsappScope()
  const today = useWorkspaceToday()
  const months = useMemo(() => monthOptions(today), [today])
  const [month, setMonth] = useState(months[0].value)

  const [catalog, setCatalog] = useState(null)
  const [catalogError, setCatalogError] = useState(null)
  const [usage, setUsage] = useState(null)
  const [usageLoading, setUsageLoading] = useState(true)
  const [usageError, setUsageError] = useState(null)

  useEffect(() => {
    api.get(`${basePath}/bot/models`)
      .then(({ data }) => setCatalog(data))
      .catch(err => setCatalogError(err.response?.data?.error || 'No se pudieron cargar los modelos'))
  }, [])

  useEffect(() => {
    let cancelled = false
    setUsageLoading(true)
    setUsageError(null)
    api.get(`${basePath}/bot/usage`, { params: { month } })
      .then(({ data }) => { if (!cancelled) setUsage(data) })
      .catch(err => { if (!cancelled) setUsageError(err.response?.data?.error || 'No se pudo cargar el consumo del mes') })
      .finally(() => { if (!cancelled) setUsageLoading(false) })
    return () => { cancelled = true }
  }, [month])

  return (
    <div className="space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200 mb-1">Modelo</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
          Cada mensaje de un cliente es una llamada a la IA. Se paga lo que entra (instrucciones, documentos y la conversación) y lo
          que sale (la respuesta); las instrucciones fijas se leen de la caché, que es mucho más barata.
        </p>
        {catalogError && <p className="text-sm text-red-600 dark:text-red-400">{catalogError}</p>}
        {!catalog && !catalogError && <p className="text-sm text-gray-400">Cargando…</p>}
        {catalog && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {catalog.models.map(m => (
                <ModelCard key={m.key} model={m} selected={m.key === model} saved={m.key === savedModel} onSelect={onChange} />
              ))}
            </div>
            <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2">{profileNote(catalog.profile)}</p>
            {model !== savedModel && (
              <p className="text-xs text-primary-600 dark:text-primary-400 mt-2">
                Sin guardar: el bot lo usa cuando toques Guardar. La pestaña Probar ya responde con este modelo.
              </p>
            )}
          </>
        )}
      </section>

      <section>
        <div className="flex items-center justify-between gap-3 mb-3">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Consumo del mes</h3>
          <select
            value={month}
            onChange={e => setMonth(e.target.value)}
            aria-label="Mes"
            className="text-sm border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 rounded-lg px-2 py-1"
          >
            {months.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
        {usageError && <p className="text-sm text-red-600 dark:text-red-400">{usageError}</p>}
        {usageLoading && !usageError && <p className="text-sm text-gray-400">Cargando…</p>}
        {!usageLoading && usage && !usageError && <UsageSection usage={usage} />}
      </section>
    </div>
  )
}
