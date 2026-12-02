// Soltar conexiones de Google sin romper las demás (services/googleRevoke.service.js):
//  - revokeGoogleToken: 200 y 400 invalid_token cuentan como hecho; un timeout no
//    lanza ni loguea el token;
//  - se revoca en Google solo con la ÚLTIMA conexión de esa cuenta (todos los
//    workspaces), con la lista de dónde sigue conectada si no;
//  - el caso del pedido: misma cuenta en GA4 de un proyecto y YouTube de otro →
//    desconectar YouTube no revoca, desconectar después GA4 sí;
//  - cuenta desconocida (legacy sin sub ni email) → no se revoca;
//  - dos desconexiones simultáneas: la última revoca (lock por cuenta).
jest.mock('../../src/lib/prisma', () => ({
  projectIntegration:       { findMany: jest.fn(), findUnique: jest.fn(), deleteMany: jest.fn() },
  googleCalendarConnection: { findMany: jest.fn(), findUnique: jest.fn(), deleteMany: jest.fn() },
  $transaction: jest.fn(),
  $queryRaw:    jest.fn(),
}))
jest.mock('axios')

const axios  = require('axios')
const prisma = require('../../src/lib/prisma')
const { encrypt } = require('../../src/lib/encryption')
const { revokeGoogleToken, releaseGoogleConnections, previewRelease, describeUses } = require('../../src/services/googleRevoke.service')

const VIEWER = { workspaceId: 1, userId: 3 }

// Base en memoria: filas vivas de integraciones y calendarios. Las consultas del
// servicio se resuelven contra esto, así el test describe estados y no mocks.
let db
function setupDb({ integrations = [], calendars = [] }) {
  db = { integrations: [...integrations], calendars: [...calendars] }
  const matches = (row, where) => {
    if (where.id?.notIn && where.id.notIn.includes(row.id)) return false
    if (where.id?.in && !where.id.in.includes(row.id)) return false
    if (where.type?.in && !where.type.in.includes(row.type)) return false
    if (where.OR) {
      return where.OR.some(c => {
        if (c.accountId !== undefined && c.accountId !== null && row.accountId !== c.accountId) return false
        if (c.accountId === null && row.accountId !== null) return false
        if (c.accountEmail && (row.accountEmail || '').toLowerCase() !== c.accountEmail.equals.toLowerCase()) return false
        return true
      })
    }
    return true
  }
  const withRels = r => ({ ...r, project: { name: r.projectName }, user: { name: r.userName } })
  prisma.projectIntegration.findMany.mockImplementation(async ({ where }) => db.integrations.filter(r => matches(r, where)).map(withRels))
  prisma.googleCalendarConnection.findMany.mockImplementation(async ({ where }) => db.calendars.filter(r => matches(r, where)).map(withRels))
  prisma.projectIntegration.findUnique.mockImplementation(async ({ where }) => db.integrations.find(r => r.id === where.id) || null)
  prisma.googleCalendarConnection.findUnique.mockImplementation(async ({ where }) => db.calendars.find(r => r.id === where.id) || null)
  prisma.projectIntegration.deleteMany.mockImplementation(async ({ where }) => {
    db.integrations = db.integrations.filter(r => !where.id.in.includes(r.id)); return { count: 1 }
  })
  prisma.googleCalendarConnection.deleteMany.mockImplementation(async ({ where }) => {
    db.calendars = db.calendars.filter(r => !where.id.in.includes(r.id)); return { count: 1 }
  })
  prisma.$transaction.mockImplementation(async (cb) => cb(prisma))
  prisma.$queryRaw.mockResolvedValue([])
}

const intg = (id, type, extra = {}) => ({
  id, type, workspaceId: 1, projectId: id * 10, projectName: `Proyecto ${id}`,
  accountId: 'sub-A', accountEmail: 'a@gmail.com',
  accessToken: encrypt(`access-${id}`), refreshToken: encrypt(`refresh-${id}`), ...extra,
})

beforeEach(() => {
  jest.clearAllMocks()
  axios.post.mockResolvedValue({ status: 200 })
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { console.warn.mockRestore(); console.log.mockRestore() })

describe('revokeGoogleToken', () => {
  it('200 → ok, con el token en el body form-urlencoded', async () => {
    await expect(revokeGoogleToken('tok-1')).resolves.toEqual({ ok: true })
    expect(axios.post).toHaveBeenCalledWith('https://oauth2.googleapis.com/revoke', 'token=tok-1', expect.objectContaining({
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: expect.any(Number),
    }))
  })

  it('400 invalid_token = ya estaba revocado → cuenta como hecho', async () => {
    axios.post.mockRejectedValue({ response: { status: 400, data: { error: 'invalid_token' } } })
    await expect(revokeGoogleToken('tok')).resolves.toEqual({ ok: true, alreadyRevoked: true })
  })

  it('timeout → no lanza y no loguea el token', async () => {
    axios.post.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout of 8000ms exceeded' })
    await expect(revokeGoogleToken('secreto-123')).resolves.toEqual({ ok: false })
    expect(console.warn.mock.calls.flat().join(' ')).not.toMatch(/secreto-123/)
  })
})

describe('releaseGoogleConnections', () => {
  it('misma cuenta en GA4 de un proyecto y YouTube de otro: desconectar YouTube no revoca; después GA4 sí', async () => {
    setupDb({ integrations: [intg(1, 'google_analytics'), intg(2, 'google_youtube')] })

    const first = await releaseGoogleConnections({ integrationIds: [2], viewer: VIEWER })
    expect(first.revoked).toBe(0)
    expect(first.stillConnectedIn).toEqual(['Google Analytics de Proyecto 1'])
    expect(axios.post).not.toHaveBeenCalled()
    expect(db.integrations.map(i => i.id)).toEqual([1]) // GA4 sigue

    const second = await releaseGoogleConnections({ integrationIds: [1], viewer: VIEWER })
    expect(second.revoked).toBe(1)
    expect(axios.post).toHaveBeenCalledWith(expect.any(String), 'token=refresh-1', expect.any(Object))
    expect(db.integrations).toEqual([])
  })

  it('cuenta también el Calendar personal con la misma cuenta, y las filas viejas sin sub con el mismo email', async () => {
    setupDb({
      integrations: [intg(1, 'google_youtube'), intg(2, 'google_ads', { accountId: null, accountEmail: 'A@gmail.com' })],
      calendars:    [{ id: 5, userId: 3, workspaceId: 1, accountId: 'sub-A', accountEmail: 'a@gmail.com' }],
    })
    const r = await releaseGoogleConnections({ integrationIds: [1], viewer: VIEWER })
    expect(r.revoked).toBe(0)
    expect(r.stillConnectedIn).toEqual(expect.arrayContaining(['Google Ads de Proyecto 2', 'tu Google Calendar']))
  })

  it('lo de otros workspaces cuenta, pero se muestra como número (sin nombres de otra agencia)', async () => {
    setupDb({ integrations: [intg(1, 'google_youtube'), intg(2, 'google_analytics', { workspaceId: 99, projectName: 'Secreto SA' })] })
    const r = await releaseGoogleConnections({ integrationIds: [1], viewer: VIEWER })
    expect(r.revoked).toBe(0)
    expect(r.stillConnectedIn).toEqual(['1 conexión en otro espacio de trabajo'])
  })

  it('cuenta desconocida (sin sub ni email): borra la fila pero no revoca', async () => {
    setupDb({ integrations: [intg(1, 'google_youtube', { accountId: null, accountEmail: null })] })
    const r = await releaseGoogleConnections({ integrationIds: [1] })
    expect(r).toEqual(expect.objectContaining({ revoked: 0, unknownAccount: 1 }))
    expect(axios.post).not.toHaveBeenCalled()
    expect(db.integrations).toEqual([])
  })

  it('una integración que no es de Google nunca se manda a Google', async () => {
    setupDb({ integrations: [{ id: 1, type: 'chatgpt_ads', workspaceId: 1, accessToken: encrypt('sk-secreta'), refreshToken: null, accountId: null, accountEmail: null }] })
    await releaseGoogleConnections({ integrationIds: [1] })
    expect(axios.post).not.toHaveBeenCalled()
    expect(db.integrations).toEqual([])
  })

  it('sin refresh token revoca con el access token', async () => {
    setupDb({ integrations: [intg(1, 'google_youtube', { refreshToken: null })] })
    await releaseGoogleConnections({ integrationIds: [1] })
    expect(axios.post).toHaveBeenCalledWith(expect.any(String), 'token=access-1', expect.any(Object))
  })

  it('borrando varias de la misma cuenta a la vez (workspace entero) se revoca una sola vez', async () => {
    setupDb({ integrations: [intg(1, 'google_analytics'), intg(2, 'google_youtube')], calendars: [{ id: 5, userId: 3, workspaceId: 1, accountId: 'sub-A', accountEmail: 'a@gmail.com', refreshToken: encrypt('refresh-cal') }] })
    const r = await releaseGoogleConnections({ integrationIds: [1, 2], calendarIds: [5] })
    expect(r.revoked).toBe(1)
    expect(axios.post).toHaveBeenCalledTimes(1)
  })

  it('corre el borrado local (inTx) en la misma transacción, con el lock de la cuenta', async () => {
    setupDb({ calendars: [{ id: 5, userId: 3, workspaceId: 1, accountId: 'sub-A', accountEmail: 'a@gmail.com', refreshToken: encrypt('r') }] })
    const inTx = jest.fn()
    await releaseGoogleConnections({ calendarIds: [5], inTx })
    expect(inTx).toHaveBeenCalledWith(prisma)
    expect(prisma.$queryRaw).toHaveBeenCalled()
    expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual(['google-account:id:sub-A'])
  })

  it('dos desconexiones simultáneas de la misma cuenta: la que corre segunda (después del lock) revoca', async () => {
    setupDb({ integrations: [intg(1, 'google_analytics'), intg(2, 'google_youtube')] })
    // El lock serializa: simulamos el orden que impone Postgres corriendo las
    // transacciones de a una, aunque las dos llamadas arranquen juntas.
    let chain = Promise.resolve()
    prisma.$transaction.mockImplementation((cb) => { const run = chain.then(() => cb(prisma)); chain = run.catch(() => {}); return run })

    const [a, b] = await Promise.all([
      releaseGoogleConnections({ integrationIds: [1] }),
      releaseGoogleConnections({ integrationIds: [2] }),
    ])
    expect(a.revoked + b.revoked).toBe(1)
    expect(axios.post).toHaveBeenCalledTimes(1)
    expect(db.integrations).toEqual([])
  })
})

describe('previewRelease', () => {
  it('[] y sin cuenta desconocida = es la última (desconectar revoca)', async () => {
    setupDb({ integrations: [intg(1, 'google_youtube')] })
    await expect(previewRelease({ integrationId: 1, viewer: VIEWER })).resolves.toEqual({ stillConnectedIn: [], unknownAccount: false })
  })

  it('lista los otros usos sin tocar nada', async () => {
    setupDb({ integrations: [intg(1, 'google_youtube'), intg(2, 'google_search_console')] })
    const r = await previewRelease({ integrationId: 1, viewer: VIEWER })
    expect(r.stillConnectedIn).toEqual(['Search Console de Proyecto 2'])
    expect(prisma.projectIntegration.deleteMany).not.toHaveBeenCalled()
  })
})

describe('describeUses', () => {
  it('el Calendar de otra persona del mismo workspace va con su nombre', () => {
    expect(describeUses({ integrations: [], calendars: [{ userId: 8, workspaceId: 1, user: { name: 'Ana' } }] }, VIEWER))
      .toEqual(['el Google Calendar de Ana'])
  })
})
