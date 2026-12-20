// Sección "Cuándo" de crear tarea (TaskWhenSection): las filas se abren de a una, cada
// fila cerrada muestra su valor, y lo elegido llega a POST /tasks vía when.body().
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('../../hooks/useWorkspaceToday', () => ({ default: () => '2026-12-20' })) // domingo
vi.mock('../../components/HowToButton', () => ({ default: () => null }))

import TaskWhenSection, { useTaskWhen } from '../../components/dashboard/TaskWhenSection'

let latest
function Harness({ defaultDueDate }) {
  const when = useTaskWhen({ defaultDueDate })
  latest = when
  return <TaskWhenSection when={when} />
}

const row = name => screen.getByRole('button', { name: new RegExp(`^${name}`) })

describe('TaskWhenSection', () => {
  it('cerrada muestra los valores por defecto', () => {
    render(<Harness />)
    expect(row('La hago').textContent).toContain('Hoy')
    expect(row('Horario en el Calendario').textContent).toContain('Sin reservar')
    expect(row('Fecha límite').textContent).toContain('Sin fecha límite')
    expect(latest.body()).toEqual({})
    expect(latest.actionLabel('Agregar tarea')).toBe('Agregar tarea')
  })

  it('las filas se abren de a una', () => {
    render(<Harness />)
    fireEvent.click(row('La hago'))
    expect(row('La hago').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(row('Fecha límite'))
    expect(row('Fecha límite').getAttribute('aria-expanded')).toBe('true')
    expect(row('La hago').getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(row('Fecha límite'))
    expect(row('Fecha límite').getAttribute('aria-expanded')).toBe('false')
  })

  it('otro día + horario: el horario dice qué día bloquea y el botón programa', () => {
    render(<Harness />)
    fireEvent.click(row('La hago'))
    fireEvent.change(screen.getByLabelText('Día en que la hacés'), { target: { value: '2026-12-23' } })
    expect(row('La hago').textContent).toContain('Mié 23 dic')
    expect(screen.getByText(/pestaña Programadas/)).toBeTruthy()

    fireEvent.click(row('Horario en el Calendario'))
    fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '10:00' } })
    fireEvent.change(screen.getByLabelText('Duración'), { target: { value: '60' } })
    expect(screen.getByText('el mié 23 dic')).toBeTruthy()
    expect(row('Horario en el Calendario').textContent).toContain('10:00 – 11:00')

    expect(latest.body()).toEqual({ scheduledFor: '2026-12-23', scheduledTime: '10:00', scheduledDurationMins: 60 })
    expect(latest.actionLabel('Agregar tarea')).toBe('Programar para el mié 23 dic')
  })

  it('"Se repite" arma la serie y deja la fecha límite como "No aplica"', () => {
    render(<Harness defaultDueDate="2026-12-28" />)
    expect(row('Fecha límite').textContent).toContain('Lun 28 dic')
    fireEvent.click(row('La hago'))
    fireEvent.click(screen.getByRole('button', { name: 'Se repite' }))
    fireEvent.click(screen.getByRole('button', { name: 'Lun' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mié' }))

    expect(row('La hago').textContent).toContain('Los lunes y miércoles')
    const due = row('Fecha límite')
    expect(due.disabled).toBe(true)
    expect(due.textContent).toContain('No aplica a una recurrente')
    expect(latest.body()).toEqual({ recurrence: { frequency: 'weekly', weekdays: [1, 3] } })
    expect(latest.actionLabel('Agregar tarea')).toBe('Crear tarea recurrente')
  })
})
