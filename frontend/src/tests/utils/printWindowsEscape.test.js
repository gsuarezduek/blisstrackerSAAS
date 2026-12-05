/**
 * Ventanas de impresión (window.open + document.write): todo dato que escribió una
 * persona o una IA entra escapado. La ventana comparte el origen de la app y el
 * token de sesión vive en localStorage, así que un nombre como
 * `<img src=x onerror=...>` era ejecución de código con la sesión de quien imprime.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { escapeHtml } from '../../utils/escapeHtml'
import { printProcess } from '../../utils/printProcess'
import { printAccountabilityChart } from '../../components/eos/personas/accountabilityHelpers'
import { printVTO } from '../../components/eos/vision/printVTO'
import { printGeoAudit } from '../../components/marketing/geo/printGeoAudit'

vi.mock('../../api/client', () => ({ default: { get: vi.fn() } }))
import { exportProposalPdf } from '../../components/ventas/proposalPdf'

const EVIL = '<img src=x onerror="alert(1)">'
const ESCAPED = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'

let written
beforeEach(() => {
  written = ''
  const doc = { open: vi.fn(), write: (h) => { written += h }, close: vi.fn() }
  vi.spyOn(window, 'open').mockReturnValue({ document: doc, focus: vi.fn(), print: vi.fn() })
})

function expectEscaped() {
  expect(written).not.toContain(EVIL)
  expect(written).not.toMatch(/<img[^>]*onerror/i)
  expect(written).toContain(ESCAPED)
}

describe('escapeHtml', () => {
  test('escapa los cinco caracteres y tolera null', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
    expect(escapeHtml(null)).toBe('')
    expect(escapeHtml(42)).toBe('42')
  })
})

describe('ventanas de impresión', () => {
  test('organigrama: puesto, persona y responsabilidades', () => {
    printAccountabilityChart(
      [{ id: 1, parentId: null, order: 0, seat: EVIL, userId: 5, accountabilities: [EVIL] }],
      [{ id: 5, name: EVIL }],
    )
    expectEscaped()
    expect(written.split(ESCAPED).length - 1).toBe(3)
  })

  test('proceso: nombre, pasos y descripción con **negrita**', () => {
    printProcess({
      name: EVIL, status: 'documented', ownerRole: null,
      description: `**fuerte** ${EVIL}`,
      steps: [{ order: 0, title: EVIL, description: `- ${EVIL}` }],
    }, [])
    expectEscaped()
    expect(written).toContain('<strong>fuerte</strong>')
  })

  test('VTO: valores, textos, rocas, issues y nombre del workspace', () => {
    printVTO(
      { coreValues: [{ name: EVIL, description: EVIL }], purpose: EVIL, threeYearRevenue: EVIL, oneYearGoals: [EVIL] },
      EVIL,
      [{ title: EVIL, status: 'on_track', ownerId: 5 }],
      [{ id: 5, name: EVIL }],
      [{ title: EVIL, priority: 'high' }],
      '2026-Q4',
    )
    expectEscaped()
  })

  test('VTO: el texto enriquecido conserva formato, saneado', () => {
    printVTO({ purpose: `<p><strong>Ok</strong>${EVIL}</p>` }, 'WS', [], [], [], '2026-Q4')
    expect(written).toContain('<strong>Ok</strong>')
    expect(written).not.toMatch(/onerror/i)
  })

  test('auditoría GEO: conclusiones de la IA, proyecto y URL', () => {
    printGeoAudit(
      { score: 50, url: EVIL, createdAt: '2026-12-01' },
      [{ severity: 'high', title: EVIL, description: EVIL, action: EVIL, impact: EVIL }],
      [{ title: EVIL, description: EVIL }],
      EVIL,
    )
    expectEscaped()
  })

  test('propuesta: un color de marca que no es hex no entra al <style>', async () => {
    await exportProposalPdf(
      { title: 'P', createdAt: '2026-12-01', content: '<p>x</p>' },
      { workspace: { name: 'WS', brandColors: [{ hex: 'red;}</style><script>alert(1)</script>' }] } },
    )
    expect(written).not.toContain('<script>alert(1)')
    expect(written).toContain('--accent: #F7931A')
  })
})
