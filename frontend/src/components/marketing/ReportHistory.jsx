// "Comparar con meses anteriores": serie de los últimos meses por sección del informe.
// Los datos vienen en `data.history` (backend: services/monthlyReport/history.js) y llegan
// por contexto desde ReportViewer, así cada SectionCard solo pone <SectionHistory sectionKey=…/>.
// SVG propio dibujado al ancho real, sin hover obligatorio: valores y flechas siempre visibles
// (se ven igual en el PDF); el tooltip del hover solo agrega el valor exacto.
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { fmt } from './ReportViewerParts'

export const ReportHistoryContext = createContext({ history: null, brandPrimary: '#f97316', printMode: false })

// ── Helpers (puros, testeados) ────────────────────────────────────────────────

const MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

export function historyMonthLabel(month, withYear = false) {
  const [y, m] = month.split('-').map(Number)
  return withYear ? `${MONTHS_ES[m - 1]} ${String(y).slice(2)}` : MONTHS_ES[m - 1]
}

// Valor compacto para la etiqueta de la barra (el ancho por mes es chico)
export function formatHistoryValue(v, format) {
  if (v == null) return '—'
  if (format === 'percent') return `${fmt(v, 2)}%`
  if (format === 'decimal') return fmt(v, 1)
  const abs = Math.abs(v)
  const compact = abs >= 1e6 ? `${fmt(v / 1e6, 1)}M` : abs >= 1e4 ? `${fmt(v / 1e3, 1)}k` : fmt(v)
  return format === 'money' ? `$${compact}` : compact
}

// Cambio contra el mes anterior. Tasas y posiciones → diferencia absoluta (en puntos);
// volúmenes → % (salvo que el mes anterior sea ≤ 0, ej. "seguidores nuevos" negativo: ahí absoluta).
export function historyDelta(curr, prev, metric) {
  if (curr == null || prev == null) return null
  const diff = curr - prev
  if (diff === 0) return { dir: 0, good: null, text: '=' }
  const dir  = diff > 0 ? 1 : -1
  const good = metric.invert ? dir < 0 : dir > 0
  const arrow = dir > 0 ? '↑' : '↓'
  if (metric.format === 'percent') return { dir, good, text: `${arrow}${fmt(Math.abs(diff), 1)} pts` }
  if (metric.format === 'decimal') return { dir, good, text: `${arrow}${fmt(Math.abs(diff), 1)}` }
  if (prev <= 0) return { dir, good, text: `${arrow}${formatHistoryValue(Math.abs(diff), metric.format)}` }
  const pct = Math.abs(diff / prev * 100)
  return { dir, good, text: `${arrow}${pct >= 100 ? fmt(pct) : fmt(pct, 1)}%` }
}

// ¿El mes resaltado es el mejor de la serie? (solo si hay ≥3 meses con dato, si no es trivial)
export function isBestMonth(values, index, invert = false) {
  const known = values.filter(v => v != null)
  if (known.length < 3 || values[index] == null) return false
  const best = invert ? Math.min(...known) : Math.max(...known)
  return values[index] === best && known.filter(v => v === best).length === 1
}

// Valor exacto para el tooltip (la etiqueta de la barra va compacta: "$12,3k")
export function formatHistoryExact(v, format) {
  if (v == null) return 'Sin datos'
  if (format === 'percent') return `${fmt(v, 2)}%`
  if (format === 'decimal') return fmt(v, 1)
  if (format === 'money') return `$${fmt(v, Math.abs(v) >= 1000 ? 0 : 2)}`
  return fmt(v)
}

// Escala "redonda" para las líneas guía: ~`count` tramos con paso 1/2/2,5/5 × 10^n
export function niceTicks(min, max, count = 3) {
  if (!(max > min)) max = min + 1
  const raw = (max - min) / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const f = raw / pow
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow
  const first = Math.floor(min / step + 1e-9) * step
  const last = Math.ceil(max / step - 1e-9) * step
  const ticks = []
  for (let t = first; t <= last + step / 2; t += step) ticks.push(Number(t.toFixed(10)))
  return ticks
}

// Rótulo de una línea guía: compacto, pero sin redondear un paso fraccionario ("2,5", no "3")
function tickLabel(t, format) {
  if ((format === 'number' || format === 'money') && !Number.isInteger(t) && Math.abs(t) < 1e4) {
    return `${format === 'money' ? '$' : ''}${fmt(t, 2)}`
  }
  return formatHistoryValue(t, format)
}

const MONTHS_LONG = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
const monthLong = (month) => { const [y, m] = month.split('-').map(Number); return `${MONTHS_LONG[m - 1]} ${y}` }

// Barra con esquinas redondeadas solo del lado del valor (arriba si es positiva, abajo si es negativa)
function barPath(x, w, base, end) {
  const h = Math.max(Math.abs(base - end), 1.5)
  const up = end <= base
  const tip = up ? base - h : base + h
  const r = Math.min(4, w / 2, h)
  const k = up ? 1 : -1
  return `M ${x} ${base} L ${x} ${tip + k * r} Q ${x} ${tip} ${x + r} ${tip} L ${x + w - r} ${tip} Q ${x + w} ${tip} ${x + w} ${tip + k * r} L ${x + w} ${base} Z`
}

const HEIGHT = 178
const PAD_TOP = 20        // espacio para la etiqueta de valor sobre la barra más alta
const PAD_LEFT = 42       // rótulos de las líneas guía
const PAD_RIGHT = 6
const PLOT_BOTTOM = 136
const LABEL_Y = 154
const DELTA_Y = 170

// Se dibuja al ancho real del contenedor (como GeoScoreChart): si se estirara un SVG fijo,
// en una tarjeta a todo el ancho los textos y las barras quedarían 2–3 veces más grandes.
export function HistoryChart({ months, metric, highlight = [], partialMonth = null, color = '#f97316' }) {
  const wrapRef = useRef(null)
  const [width, setWidth] = useState(560)
  const [active, setActive] = useState(null)
  const uid = useId().replace(/:/g, '')

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => { if (el.clientWidth) setWidth(el.clientWidth) }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const values = metric.values
  const n = months.length
  const plotW = Math.max(width - PAD_LEFT - PAD_RIGHT, 120)
  const slot = plotW / n
  const cx = (i) => PAD_LEFT + slot * i + slot / 2
  const spansYears = new Set(months.map(m => m.slice(0, 4))).size > 1
  const isHi = (i) => highlight.includes(months[i])

  const known = values.filter(v => v != null)
  const isLine = metric.chart === 'line'

  // Escala: barras desde 0 (admite negativos: "seguidores nuevos" puede bajar);
  // línea con rango min–max para que se note la variación de una tasa.
  let ticks
  if (isLine) {
    const min = Math.min(...known)
    const max = Math.max(...known)
    const range = max - min || Math.abs(max) || 1
    ticks = niceTicks(min - range * 0.15, max + range * 0.15)
  } else {
    ticks = niceTicks(Math.min(0, ...known), Math.max(0, ...known))
  }
  // Barras con meses negativos: el piso es el mínimo real (+10%), no la guía redonda de abajo,
  // para que un "-20" no se coma un tercio del gráfico. Las guías fuera del rango no se dibujan.
  const minKnown = Math.min(0, ...known)
  const lo = isLine || minKnown === 0 ? ticks[0] : minKnown - (ticks[ticks.length - 1] - minKnown) * 0.1
  const hi = ticks[ticks.length - 1]
  ticks = ticks.filter(t => t >= lo)
  const yFor = (v) => PLOT_BOTTOM - ((v - lo) / (hi - lo)) * (PLOT_BOTTOM - PAD_TOP)
  const baseline = isLine ? PLOT_BOTTOM : yFor(0)

  const barW = Math.min(slot * 0.52, 40)

  // Tramos de la línea: se corta donde falta el dato (no se interpola un mes sin snapshot)
  const segments = []
  if (isLine) {
    let cur = []
    values.forEach((v, i) => {
      if (v == null) { if (cur.length) segments.push(cur); cur = [] }
      else cur.push([cx(i), yFor(v)])
    })
    if (cur.length) segments.push(cur)
  }

  // Tooltip del mes activo (mouse, toque o foco con el teclado)
  const act = active
  const actV = act != null ? values[act] : null
  const actDelta = act > 0 ? historyDelta(actV, values[act - 1], metric) : null
  const TIP_W = 172
  const actX = act != null ? cx(act) : 0
  const actY = actV != null ? Math.min(yFor(actV), baseline) : baseline
  const tipLeft = Math.min(Math.max(actX - TIP_W / 2, 0), width - TIP_W)
  const tipBelow = actY < 78

  return (
    <div ref={wrapRef} className="relative select-none" onMouseLeave={() => setActive(null)}>
      <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} className="block max-w-full h-auto overflow-visible"
        role="img" aria-label={`${metric.label}, últimos ${n} meses`}>
        <defs>
          <linearGradient id={`${uid}-bar`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} />
            <stop offset="100%" stopColor={color} stopOpacity="0.78" />
          </linearGradient>
          <pattern id={`${uid}-partial`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill={color} fillOpacity="0.3" />
            <line x1="0" y1="0" x2="0" y2="5" stroke={color} strokeWidth="2.5" />
          </pattern>
        </defs>

        {/* Líneas guía con el valor, muy tenues */}
        {ticks.map(t => {
          const y = yFor(t)
          const isZero = !isLine && t === 0
          return (
            <g key={t}>
              <line x1={PAD_LEFT} y1={y} x2={width - PAD_RIGHT} y2={y} stroke="currentColor" strokeWidth="1"
                strokeDasharray={isZero ? undefined : '2 4'}
                className={isZero ? 'text-gray-200 dark:text-gray-600' : 'text-gray-200/80 dark:text-gray-700'} />
              <text x={PAD_LEFT - 8} y={y} textAnchor="end" dominantBaseline="middle" fontSize="10" className="fill-gray-400 dark:fill-gray-500">
                {tickLabel(t, metric.format)}
              </text>
            </g>
          )
        })}

        {/* Columna del mes activo */}
        {act != null && (
          <rect x={cx(act) - slot / 2 + 2} y={PAD_TOP - 14} width={slot - 4} height={PLOT_BOTTOM - PAD_TOP + 14} rx="6"
            className="no-print fill-gray-100/70 dark:fill-gray-700/40" />
        )}

        {isLine && segments.map((seg, si) => (
          <polyline key={si} points={seg.map(p => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" />
        ))}

        {values.map((v, i) => {
          const x = cx(i)
          const hiM = isHi(i)
          const on = hiM || i === act
          const partial = months[i] === partialMonth
          const label = `${formatHistoryValue(v, metric.format)}${partial ? '*' : ''}`
          if (v == null) {
            return (
              <text key={i} x={x} y={baseline - 6} textAnchor="middle" fontSize="10" className="fill-gray-300 dark:fill-gray-600">
                s/d
              </text>
            )
          }
          const y = yFor(v)
          // Barra negativa: la etiqueta va sobre la línea base (debajo chocaría con el mes)
          const labelY = isLine || v >= 0 ? y - 7 : baseline - 6
          const fill = partial ? `url(#${uid}-partial)` : v < 0 ? '#ef4444' : hiM ? `url(#${uid}-bar)` : color
          const opacity = partial || hiM ? 1 : v < 0 ? (i === act ? 0.55 : 0.35) : i === act ? 0.5 : 0.26
          return (
            <g key={i}>
              {isLine ? (
                <circle cx={x} cy={y} r={on ? 5 : 3.5} fill={on ? color : 'white'} stroke={on ? 'white' : color}
                  strokeWidth={on ? 2.5 : 2} className={on ? undefined : 'dark:fill-gray-800'} />
              ) : (
                <path d={barPath(x - barW / 2, barW, baseline, y)} fill={fill} fillOpacity={opacity} />
              )}
              <text
                x={x} y={labelY} textAnchor="middle" fontSize={hiM ? 11.5 : 10.5} fontWeight={on ? 700 : 500}
                fill={on ? color : undefined} className={on ? undefined : 'fill-gray-500 dark:fill-gray-400'}
              >
                {label}
              </text>
            </g>
          )
        })}

        {months.map((m, i) => {
          const d = i > 0 ? historyDelta(values[i], values[i - 1], metric) : null
          const on = isHi(i) || i === act
          return (
            <g key={m}>
              <text
                x={cx(i)} y={LABEL_Y} textAnchor="middle" fontSize="11" fontWeight={on ? 700 : 400}
                className={on ? 'fill-gray-800 dark:fill-gray-100' : 'fill-gray-400 dark:fill-gray-500'}
              >
                {historyMonthLabel(m, spansYears && (i === 0 || m.endsWith('-01')))}
              </text>
              {d && (
                <text
                  x={cx(i)} y={DELTA_Y} textAnchor="middle" fontSize="10" fontWeight="600"
                  className={d.good == null ? 'fill-gray-400' : d.good ? 'fill-green-600 dark:fill-green-400' : 'fill-red-500 dark:fill-red-400'}
                >
                  {d.text}
                </text>
              )}
            </g>
          )
        })}

        {/* Zonas de hover/tap: la columna completa de cada mes */}
        {months.map((m, i) => (
          <rect
            key={`hit-${m}`}
            x={PAD_LEFT + slot * i} y={0} width={slot} height={HEIGHT}
            fill="transparent"
            className="no-print cursor-pointer outline-none"
            tabIndex={0}
            aria-label={`${monthLong(m)}: ${formatHistoryExact(values[i], metric.format)}`}
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            onClick={() => setActive(i)}
          />
        ))}
      </svg>

      {act != null && (
        <div
          className="no-print pointer-events-none absolute z-10 rounded-xl border border-gray-200 dark:border-gray-700 bg-white/95 dark:bg-gray-800/95 shadow-lg px-3 py-2"
          style={{ left: tipLeft, width: TIP_W, top: tipBelow ? actY + 12 : actY - 12, transform: tipBelow ? undefined : 'translateY(-100%)' }}
          role="tooltip"
        >
          <p className="text-xs font-semibold text-gray-900 dark:text-white">
            {monthLong(months[act])}{months[act] === partialMonth ? ' (parcial)' : ''}
          </p>
          <p className="text-[11px] text-gray-400 dark:text-gray-500">{metric.label}</p>
          <p className="mt-0.5 text-base font-bold leading-tight" style={{ color: actV != null ? color : undefined }}>
            {formatHistoryExact(actV, metric.format)}
          </p>
          {actDelta && (
            <p className={`text-[11px] mt-0.5 font-medium ${actDelta.good == null ? 'text-gray-400' : actDelta.good ? 'text-green-600 dark:text-green-400' : 'text-red-500 dark:text-red-400'}`}>
              {actDelta.text} vs. {MONTHS_LONG[Number(months[act - 1].slice(5)) - 1].toLowerCase()}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Bloque dentro de cada tarjeta ────────────────────────────────────────────

export function SectionHistory({ sectionKey }) {
  const { history, brandPrimary, printMode } = useContext(ReportHistoryContext)
  const data = history?.sections?.[sectionKey]
  const [open, setOpen] = useState(true)
  const [metricKey, setMetricKey] = useState(null)
  if (!data?.metrics?.length) return null

  const metric = data.metrics.find(m => m.key === metricKey) || data.metrics[0]
  const months = history.months
  const highlight = history.highlight?.length ? history.highlight : [months[months.length - 1]]
  const hiIndex = months.indexOf(highlight[highlight.length - 1])
  const best = highlight.length === 1 && isBestMonth(metric.values, hiIndex, metric.invert)
  const expanded = open || printMode

  return (
    <div className="mt-5 pt-4 border-t border-gray-100 dark:border-gray-700 print-break-avoid">
      <div className="flex items-center justify-between gap-2 mb-2">
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          disabled={printMode}
          className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide flex items-center gap-1.5"
          aria-expanded={expanded}
        >
          {!printMode && <span className={`no-print inline-block transition-transform ${expanded ? 'rotate-90' : ''}`}>›</span>}
          Últimos {months.length} meses{printMode ? ` · ${metric.label}` : ''}
        </button>
        {expanded && best && (
          <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ color: brandPrimary, backgroundColor: `${brandPrimary}1a` }}>
            Mejor mes del período
          </span>
        )}
      </div>

      {expanded && (
        <>
          {!printMode && data.metrics.length > 1 && (
            <div className="no-print flex flex-wrap gap-1.5 mb-2">
              {data.metrics.map(m => {
                const active = m.key === metric.key
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setMetricKey(m.key)}
                    className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${active ? 'text-white border-transparent' : 'border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'}`}
                    style={active ? { backgroundColor: brandPrimary } : undefined}
                    aria-pressed={active}
                  >
                    {m.label}
                  </button>
                )
              })}
            </div>
          )}
          <HistoryChart
            months={months}
            metric={metric}
            highlight={highlight}
            partialMonth={history.partialMonth}
            color={brandPrimary}
          />
          {history.partialMonth && (
            <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">* Mes en curso: datos parciales.</p>
          )}
        </>
      )}
    </div>
  )
}
