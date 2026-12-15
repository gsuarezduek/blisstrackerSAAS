import { useState } from 'react'
import { fmtMoney } from '../../../utils/format'
import { LINE_FILL, LINE_STROKE, fmtCompactMoney, niceScale, shortWeek, useElementWidth } from './chartKit'

const HEIGHT = 180
const PAD = { top: 12, right: 12, bottom: 22, left: 64 }

export const currencyLabel = c => (c === 'ARS' ? 'pesos' : c === 'USD' ? 'dólares' : c === 'BTC' ? 'bitcoin' : c)

/**
 * Evolución semanal del total operativo de UNA moneda (GET /balances/history):
 * el total (disponible + fondos) al cierre de cada semana. Línea de 2px,
 * lavado del área al 10%, punto final con anillo del color de la superficie y
 * el valor de hoy rotulado. Hover/foco: línea vertical que se engancha a la
 * semana más cercana. Abajo, la misma data como tabla.
 * `series`: { currency, hasFunds, points: [{ week, balance, funds }] }.
 */
export default function BalanceHistoryChart({ series }) {
  const [ref, width] = useElementWidth()
  const [active, setActive] = useState(null)
  const { currency, points, hasFunds } = series
  const values = points.map(p => Number(p.balance))
  const scale = niceScale(Math.min(...values), Math.max(...values))
  const plotW = Math.max(120, width - PAD.left - PAD.right)
  const plotH = HEIGHT - PAD.top - PAD.bottom
  const x = i => PAD.left + (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW)
  const y = v => PAD.top + plotH - ((v - scale.min) / (scale.max - scale.min)) * plotH
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  const base = y(Math.max(scale.min, 0)).toFixed(1)
  const area = `${path} L${x(values.length - 1).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`
  const last = values.length - 1
  const slot = plotW / Math.max(1, points.length - 1)
  // Una etiqueta cada ~70px, contando desde la última (hoy) hacia atrás.
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 70))))
  const shown = active ?? last
  const first = values[0]
  const change = values[last] - first

  return (
    <div ref={ref} className="relative">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 mb-1">
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {shown === last ? 'Hoy' : `Semana del ${shortWeek(points[shown].week, true)}`}:{' '}
          <span className="font-semibold text-gray-900 dark:text-white tabular-nums">{fmtMoney(points[shown].balance, currency)}</span>
          {hasFunds && Number(points[shown].funds) !== 0 && (
            <span className="text-gray-400"> · {fmtMoney(points[shown].funds, currency)} en fondos</span>
          )}
        </p>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Desde el {shortWeek(points[0].week, true)}:{' '}
          <span className={`font-medium tabular-nums ${change > 0 ? 'text-green-600 dark:text-green-400' : change < 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>
            {change > 0 ? '+' : ''}{fmtMoney(change, currency)}
          </span>
        </p>
      </div>
      <svg width={width} height={HEIGHT} role="img"
        aria-label={`Evolución semanal del total en ${currencyLabel(currency)}: de ${fmtMoney(points[0].balance, currency)} a ${fmtMoney(points[last].balance, currency)}`}
        className="block overflow-visible">
        {scale.ticks.map(t => (
          <g key={t}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} strokeWidth={1}
              className={t === 0 ? 'stroke-gray-300 dark:stroke-gray-600' : 'stroke-gray-100 dark:stroke-gray-700'} />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-gray-400 text-[10px] tabular-nums">{fmtCompactMoney(t, currency)}</text>
          </g>
        ))}
        {points.map((p, i) => (last - i) % labelEvery === 0 && (
          <text key={p.week} x={x(i)} y={HEIGHT - 6} textAnchor="middle" className="fill-gray-400 text-[10px]">{shortWeek(p.week)}</text>
        ))}

        <path d={area} className={LINE_FILL} fillOpacity={0.1} />
        <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={LINE_STROKE} />

        {active != null && (
          <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} strokeWidth={1} className="stroke-gray-300 dark:stroke-gray-600" />
        )}
        <circle cx={x(shown)} cy={y(values[shown])} r={4.5} strokeWidth={2} className={`${LINE_FILL} stroke-white dark:stroke-gray-800`} />

        {/* Zonas de hover: una por semana, del ancho de su tramo (más grandes que la marca). */}
        {points.map((p, i) => (
          <rect key={p.week} x={x(i) - slot / 2} y={PAD.top} width={slot} height={plotH} fill="transparent"
            tabIndex={0} aria-label={`Semana del ${shortWeek(p.week, true)}: ${fmtMoney(p.balance, currency)}`}
            onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(i)} onBlur={() => setActive(null)} className="outline-none" />
        ))}
      </svg>

      <details className="mt-3">
        <summary className="text-xs text-gray-500 dark:text-gray-400 cursor-pointer hover:text-gray-700 dark:hover:text-gray-200">Ver como tabla</summary>
        <table className="w-full text-xs mt-2">
          <thead>
            <tr className="text-left text-gray-400 border-b border-gray-100 dark:border-gray-700">
              <th className="py-1 font-medium">Semana del</th>
              <th className="py-1 font-medium text-right">Total</th>
              {hasFunds && <th className="py-1 font-medium text-right">En fondos</th>}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {[...points].reverse().map((p, i) => (
              <tr key={p.week} className="border-b border-gray-50 dark:border-gray-700/50 text-gray-700 dark:text-gray-300">
                <td className="py-1">{shortWeek(p.week, true)}{i === 0 ? ' (hoy)' : ''}</td>
                <td className="py-1 text-right">{fmtMoney(p.balance, currency)}</td>
                {hasFunds && <td className="py-1 text-right">{fmtMoney(p.funds, currency)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}
