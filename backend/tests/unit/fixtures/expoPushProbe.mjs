// Lo corre tests/unit/pushNotificationExpo.test.js en un proceso de Node aparte:
// expo-server-sdk es ESM-only y Jest no lo puede cargar. Ejercita el servicio real
// con Prisma y el fetch global reemplazados, sin red, e imprime lo que mandó en JSON.
import { createRequire } from 'node:module'
import zlib from 'node:zlib'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..')
const require = createRequire(path.join(root, 'package.json'))

const deleted = []
const prismaPath = require.resolve('./src/lib/prisma')
require.cache[prismaPath] = {
  id: prismaPath, filename: prismaPath, loaded: true,
  exports: {
    deviceToken: {
      findMany: async () => [
        { id: 1, token: 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]' },
        { id: 2, token: 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]' },
        { id: 3, token: 'no-es-un-token' },
      ],
      deleteMany: async args => { deleted.push(args); return { count: 1 } },
    },
  },
}

const requests = []
globalThis.fetch = async (url, init) => {
  const encoding = new Headers(init.headers).get('content-encoding')
  const raw = Buffer.from(init.body)
  const body = encoding === 'gzip' ? zlib.gunzipSync(raw) : encoding === 'zstd' ? zlib.zstdDecompressSync(raw) : raw
  requests.push({ url: String(url), body: JSON.parse(body.toString()) })
  return new Response(JSON.stringify({ data: [
    { status: 'ok', id: 't1' },
    { status: 'error', details: { error: 'DeviceNotRegistered' } },
  ] }), { status: 200, headers: { 'content-type': 'application/json' } })
}

const svc = require('./src/services/pushNotification.service.js')
const validToken = await svc.isValidPushToken('ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]')
const invalidToken = await svc.isValidPushToken('no-es-un-token')
await svc.sendPushToUser({ userId: 5, workspaceId: 1, type: 'TASK_COMMENT', message: 'Hola', taskId: 9 })
process.stdout.write(JSON.stringify({ validToken, invalidToken, requests, deleted }))
