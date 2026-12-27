/**
 * Secretos de la cuenta (lib/userSecrets.js + lib/prisma.js + lib/mfa.js).
 *
 * lib/prisma.js omite `password` y `totpSecret` en todas las consultas. Quien los
 * necesita los pide con `omit: WITH_SECRETS`; si se olvida, todo tiene que FALLAR
 * CERRADO: un totpSecret ausente leído como "sin 2FA" saltearía el segundo factor.
 */
jest.mock('@prisma/client', () => ({ PrismaClient: jest.fn(function PrismaClient(opts) {
  this.opts = opts
  this.$extends = () => this // lib/prisma.js le suma lib/notificationEmitter.js
}) }))

const bcrypt = require('bcryptjs')
const { WITH_SECRETS, checkPassword, assertLoaded } = require('../../src/lib/userSecrets')
const { hasMfa, verifySecondFactor } = require('../../src/lib/mfa')

describe('lib/prisma.js', () => {
  it('omite password y totpSecret del User en todas las consultas', () => {
    const prisma = require('../../src/lib/prisma')
    expect(prisma.opts.omit).toEqual({ user: { password: true, totpSecret: true } })
  })

  it('WITH_SECRETS revierte exactamente esa omisión', () => {
    expect(WITH_SECRETS).toEqual({ password: false, totpSecret: false })
    expect(Object.isFrozen(WITH_SECRETS)).toBe(true)
  })
})

describe('checkPassword', () => {
  let hash
  beforeAll(async () => { hash = await bcrypt.hash('Correcta123', 4) })

  it('true con la contraseña correcta, false con otra', async () => {
    const user = { id: 1, password: hash, totpSecret: null }
    expect(await checkPassword(user, 'Correcta123')).toBe(true)
    expect(await checkPassword(user, 'otra')).toBe(false)
  })

  it('false sin usuario, sin contraseña ingresada o con cuenta sin contraseña (solo Google)', async () => {
    expect(await checkPassword(null, 'x')).toBe(false)
    expect(await checkPassword({ password: hash }, '')).toBe(false)
    expect(await checkPassword({ password: hash }, undefined)).toBe(false)
    expect(await checkPassword({ password: null }, 'x')).toBe(false)
  })

  it('falla cerrado si la consulta no trajo el campo (omit global)', async () => {
    await expect(checkPassword({ id: 1, email: 'a@b.c' }, 'x')).rejects.toThrow(/WITH_SECRETS/)
  })
})

describe('hasMfa / verifySecondFactor fallan cerrado', () => {
  it('distingue "sin 2FA" (null) de "no vino en la consulta" (ausente)', () => {
    expect(hasMfa({ id: 1, totpSecret: null, totpConfirmedAt: null })).toBe(false)
    expect(() => hasMfa({ id: 1, totpConfirmedAt: new Date() })).toThrow(/totpSecret/)
  })

  it('verifySecondFactor no acepta un usuario sin el secret cargado', async () => {
    await expect(verifySecondFactor({ id: 1 }, '123456')).rejects.toThrow(/totpSecret/)
  })

  it('assertLoaded no se queja de un usuario inexistente (lo resuelve quien llama)', () => {
    expect(() => assertLoaded(null, 'password')).not.toThrow()
  })
})
