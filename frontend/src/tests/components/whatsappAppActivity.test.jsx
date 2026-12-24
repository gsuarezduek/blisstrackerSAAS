// Recordatorio de abrir la app de WhatsApp Business (Coexistence) y aviso de
// desconexión de Meta en la bandeja de Ventas → WhatsApp.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const post = vi.fn()
vi.mock('../../api/client', () => ({ default: { post: (...a) => post(...a) } }))
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspace: { timezone: 'America/Argentina/Buenos_Aires' } }),
}))

import { appInactivityStatus, calendarDaysSince } from '../../lib/whatsappAppActivity'
import WhatsappAppActivityBanner from '../../components/ventas/WhatsappAppActivityBanner'
import WhatsappHealthBanner from '../../components/ventas/WhatsappHealthBanner'

const TZ = 'America/Argentina/Buenos_Aires'
const DAY = 24 * 60 * 60 * 1000
// 09:00 ART del 24/12.
const NOW = new Date('2026-12-24T12:00:00Z')
const health = (over = {}) => ({
  webhookHealth: 'ok', coexistence: true, lastAppActivityAt: new Date(NOW - 3 * DAY).toISOString(), ...over,
})

describe('appInactivityStatus (espejo del cron del backend)', () => {
  it('cuenta días calendario en la zona del workspace', () => {
    // 23:30 ART del 13/12: en Argentina son 11 días, en UTC ya era el 14 (10).
    const from = new Date('2026-12-14T02:30:00Z')
    expect(calendarDaysSince(from, NOW, TZ)).toBe(11)
    expect(calendarDaysSince(from, NOW, 'UTC')).toBe(10)
  })

  it('nada antes de los 10 días; ámbar a los 10, rojo a los 12', () => {
    expect(appInactivityStatus(health(), NOW, TZ)).toBeNull()
    expect(appInactivityStatus(health({ lastAppActivityAt: new Date(NOW - 10 * DAY) }), NOW, TZ))
      .toEqual({ days: 10, stage: 1, daysLeft: 4 })
    expect(appInactivityStatus(health({ lastAppActivityAt: new Date(NOW - 12 * DAY) }), NOW, TZ))
      .toEqual({ days: 12, stage: 2, daysLeft: 2 })
  })

  it('sin Coexistence, sin fecha o ya desconectado: no hay recordatorio', () => {
    const old = new Date(NOW - 15 * DAY)
    expect(appInactivityStatus(health({ coexistence: false, lastAppActivityAt: old }), NOW, TZ)).toBeNull()
    expect(appInactivityStatus(health({ lastAppActivityAt: null }), NOW, TZ)).toBeNull()
    expect(appInactivityStatus(health({ webhookHealth: 'disconnected', lastAppActivityAt: old }), NOW, TZ)).toBeNull()
    expect(appInactivityStatus(null, NOW, TZ)).toBeNull()
  })
})

describe('WhatsappAppActivityBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    post.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('no se muestra con actividad reciente', () => {
    const { container } = render(<WhatsappAppActivityBanner account={health()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('a los 10 días avisa cuántos quedan', () => {
    render(<WhatsappAppActivityBanner account={health({ lastAppActivityAt: new Date(NOW - 10 * DAY) })} />)
    expect(screen.getByText('Abrí la app de WhatsApp Business en el celular')).toBeInTheDocument()
    expect(screen.getByText(/Hace 10 días/)).toHaveTextContent('quedan unos 4')
  })

  it('pasado el corte no promete días', () => {
    render(<WhatsappAppActivityBanner account={health({ lastAppActivityAt: new Date(NOW - 16 * DAY) })} />)
    expect(screen.getByText(/Hace 16 días/)).toHaveTextContent('en cualquier momento')
  })

  it('"Ya abrí la app" lo registra y le pasa la cuenta al padre', async () => {
    const updated = health({ lastAppActivityAt: NOW.toISOString() })
    post.mockResolvedValue({ data: updated })
    const onConfirmed = vi.fn()
    render(<WhatsappAppActivityBanner account={health({ lastAppActivityAt: new Date(NOW - 12 * DAY) })} onConfirmed={onConfirmed} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ya abrí la app' }))
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(updated))
    expect(post).toHaveBeenCalledWith('/whatsapp/account/app-opened')
  })

  it('si falla, lo dice', async () => {
    post.mockRejectedValue({ response: { data: { error: 'Sin permiso' } } })
    render(<WhatsappAppActivityBanner account={health({ lastAppActivityAt: new Date(NOW - 12 * DAY) })} />)

    fireEvent.click(screen.getByRole('button', { name: 'Ya abrí la app' }))
    expect(await screen.findByText('Sin permiso')).toBeInTheDocument()
  })
})

describe('WhatsappHealthBanner: desconexión avisada por Meta', () => {
  it('muestra la causa y los pasos según el motivo', () => {
    render(<WhatsappHealthBanner account={{ webhookHealth: 'disconnected', disconnectReason: 'PRIMARY_INACTIVITY' }} />)
    expect(screen.getByText('El WhatsApp se desconectó')).toBeInTheDocument()
    expect(screen.getByText(/unos 14 días sin abrirse/)).toBeInTheDocument()
    const steps = screen.getAllByRole('listitem').map(li => li.textContent)
    expect(steps[0]).toMatch(/Abrí la app de WhatsApp Business/)
    expect(steps.at(-1)).toMatch(/el aviso se va solo/)
  })

  it('un motivo desconocido cae al texto genérico', () => {
    render(<WhatsappHealthBanner account={{ webhookHealth: 'disconnected', disconnectReason: 'ALGO_NUEVO' }} />)
    expect(screen.getByText(/Meta cortó la conexión del número con la API/)).toBeInTheDocument()
  })
})
