// El resto de los tests mockea pushNotification.service, porque expo-server-sdk es
// ESM-only y Jest no lo carga. Este corre el servicio REAL con la versión instalada
// del SDK, en un proceso de Node aparte (fixtures/expoPushProbe.mjs), con Prisma y el
// fetch global reemplazados: sin red y sin mandar pushes. Cuida lo que puede romper
// una actualización del SDK (la 8 pasó del fetch de undici al global): que valide
// tokens, que mande a Expo título, cuerpo y data, y que borre los tokens de los
// dispositivos que ya no existen.
const { execFileSync } = require('child_process')
const path = require('path')

const PROBE = path.join(__dirname, 'fixtures', 'expoPushProbe.mjs')

describe('push con el expo-server-sdk real', () => {
  let out
  beforeAll(() => {
    out = JSON.parse(execFileSync(process.execPath, [PROBE], { encoding: 'utf8', timeout: 20_000 }))
  })

  it('valida el formato de los tokens', () => {
    expect(out.validToken).toBe(true)
    expect(out.invalidToken).toBe(false)
  })

  it('manda a Expo un mensaje por dispositivo válido, con título, cuerpo y data', () => {
    expect(out.requests).toHaveLength(1)
    expect(out.requests[0].url).toBe('https://exp.host/--/api/v2/push/send')
    expect(out.requests[0].body).toEqual([
      { to: 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]', title: 'Nuevo comentario', body: 'Hola', data: { type: 'TASK_COMMENT', taskId: 9 } },
      { to: 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]', title: 'Nuevo comentario', body: 'Hola', data: { type: 'TASK_COMMENT', taskId: 9 } },
    ])
  })

  it('borra los tokens de dispositivos que Expo da por no registrados', () => {
    expect(out.deleted).toEqual([{ where: { id: { in: [2] } } }])
  })
})
