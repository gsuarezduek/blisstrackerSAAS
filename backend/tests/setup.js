process.env.JWT_SECRET      = 'test-secret-key-for-jest'
process.env.NODE_ENV        = 'test'
process.env.RESEND_API_KEY  = 're_test_dummy_key_for_jest'
// lib/encryption.js (secret TOTP del 2FA, credenciales de proyecto) exige 64 hex.
process.env.ENCRYPTION_KEY  = '0'.repeat(64)

beforeEach(() => jest.clearAllMocks())
afterAll(() => jest.restoreAllMocks())

// Supertest levanta el servidor con `listen(0)` (escucha en `::`, IPv4 e IPv6) y
// después se conecta a 127.0.0.1. En macOS, con varios workers de Jest abriendo
// servidores a la vez, a veces ese pedido llegaba al servidor de OTRO worker —
// otra suite, con otros mocks — y fallaba un test al azar con un 404, un mock sin
// llamar o "socket hang up" (1 de cada ~1000 pedidos en un experimento aislado;
// por IPv6, ninguno). Por eso nos conectamos por ::1 cuando el servidor escucha en
// IPv6, y por 127.0.0.1 solo si la máquina no tiene IPv6.
const SupertestTest = require('supertest/lib/test')
SupertestTest.prototype.serverAddress = function serverAddress(app, path) {
  if (!app.address()) this._server = app.listen(0)
  const { port, family } = app.address()
  const host = family === 'IPv6' || family === 6 ? '[::1]' : '127.0.0.1'
  return `http://${host}:${port}${path}`
}
