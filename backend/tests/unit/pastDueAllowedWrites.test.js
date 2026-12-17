/**
 * Con el pago pendiente (past_due) el middleware bloqueaba toda escritura salvo
 * Facturación, el perfil y los tokens MCP. Quien quedaba por encima del límite del plan
 * Gratis (por ejemplo, al cancelar Pro) no podía desactivar gente para volver al límite,
 * ni descargar sus archivos en zip (son POST). Ahora hay una lista blanca explícita.
 */
jest.mock('../../src/lib/prisma', () => ({
  workspace:       { findUnique: jest.fn() },
  workspaceMember: { findUnique: jest.fn(), update: jest.fn() },
  $transaction:    jest.fn(),
}))

const prisma = require('../../src/lib/prisma')
const { resolveWorkspace } = require('../../src/middleware/workspace')
const { toggleMemberActive } = require('../../src/controllers/workspace/members.controller')

const MEMBER = { workspaceId: 1, userId: 1, role: 'admin', active: true }

// Como lo arma Express: baseUrl es el prefijo del router, originalUrl la ruta completa.
async function run(method, url, status = 'past_due') {
  prisma.workspace.findUnique.mockResolvedValue({ id: 1, slug: 'acme', status, members: [MEMBER] })
  const base = url.match(/^\/api\/[^/?]+/)[0]
  const req = { method, baseUrl: base, originalUrl: url, headers: { 'x-workspace': 'acme' }, user: { userId: 1 } }
  const res = { status: jest.fn(() => res), json: jest.fn(() => res) }
  const next = jest.fn()
  await resolveWorkspace(req, res, next)
  return { blocked: res.status.mock.calls[0]?.[0] === 402, next }
}

beforeEach(() => jest.clearAllMocks())

describe('past_due: se permite', () => {
  test.each([
    ['PATCH', '/api/workspaces/current/members/7/toggle-active'],
    ['POST',  '/api/projects/12/files/download-zip'],
    ['POST',  '/api/finanzas/invoices/download-zip'],
    ['POST',  '/api/billing/checkout'],
    ['POST',  '/api/billing/portal'],
    ['PUT',   '/api/profile'],
    ['DELETE','/api/mcp-tokens/3'],
    ['GET',   '/api/finanzas/invoices/5/pdf'],
  ])('%s %s', async (method, url) => {
    const { blocked, next } = await run(method, url)
    expect(blocked).toBe(false)
    expect(next).toHaveBeenCalled()
  })
})

describe('past_due: se sigue bloqueando', () => {
  test.each([
    ['POST',  '/api/tasks'],
    ['PUT',   '/api/workspaces/current/members/7'],           // cambiar rol, no desactivar
    ['POST',  '/api/workspaces/current/members/7/toggle-active'], // otro método
    ['PATCH', '/api/workspaces/current/members/7/toggle-active/extra'],
    ['POST',  '/api/projects/12/files'],                       // subir, no descargar
    ['DELETE','/api/finanzas/invoices/download-zip'],
  ])('%s %s', async (method, url) => {
    const { blocked, next } = await run(method, url)
    expect(blocked).toBe(true)
    expect(next).not.toHaveBeenCalled()
  })
})

test('workspace al día: la lista no cambia nada', async () => {
  expect((await run('POST', '/api/tasks', 'active')).blocked).toBe(false)
})

describe('toggle-active en past_due', () => {
  function call(targetActive) {
    prisma.workspaceMember.findUnique.mockResolvedValue({ workspaceId: 1, userId: 7, role: 'member', active: targetActive })
    return new Promise((resolve, reject) => {
      const res = { statusCode: 200 }
      res.status = (c) => { res.statusCode = c; return res }
      res.json = (b) => { res.body = b; resolve(res); return res }
      Promise.resolve(toggleMemberActive({
        params: { userId: '7' }, body: {},
        workspace: { id: 1, status: 'past_due' }, workspaceMember: { role: 'admin' }, user: { userId: 1 },
      }, res, reject)).catch(reject)
    })
  }

  test('activar a alguien: 402, no suma usuarios', async () => {
    const res = await call(false)
    expect(res.statusCode).toBe(402)
    expect(res.body.code).toBe('BILLING_PAST_DUE')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  test('desactivar: pasa el chequeo y llega a la baja', async () => {
    prisma.$transaction.mockRejectedValue(new Error('llegó a la baja'))
    await expect(call(true)).rejects.toThrow('llegó a la baja')
  })
})
