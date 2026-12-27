process.env.JWT_SECRET      = 'test-secret-key-for-jest'
process.env.NODE_ENV        = 'test'
process.env.RESEND_API_KEY  = 're_test_dummy_key_for_jest'
// lib/encryption.js (secret TOTP del 2FA, credenciales de proyecto) exige 64 hex.
process.env.ENCRYPTION_KEY  = '0'.repeat(64)

beforeEach(() => jest.clearAllMocks())
afterAll(() => jest.restoreAllMocks())

// Hasta supertest 7.2, el servidor escuchaba en `::` y el pedido iba a 127.0.0.1:
// en macOS, con varios workers de Jest, a veces llegaba al servidor de OTRO worker
// (un 404 o un mock sin llamar al azar) y acá se parcheaba `serverAddress` para ir
// por ::1. Desde la 7.3 supertest escucha explícitamente en 127.0.0.1, lo que cierra
// ese cruce de raíz, y el parche rompía su nuevo arranque del servidor ("Invalid URL").
