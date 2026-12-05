/**
 * Handlers globales del proceso (lib/processHandlers.js): una promesa rechazada
 * sin catch se loguea y no tira el backend; una excepción no capturada se loguea
 * y dispara el cierre ordenado con código 1 (para que Railway reinicie).
 */
const { EventEmitter } = require('events')
const { installProcessHandlers, describe: describeErr } = require('../../src/lib/processHandlers')

function setup() {
  const proc = new EventEmitter()
  const logger = { error: jest.fn() }
  const shutdown = jest.fn()
  installProcessHandlers({ shutdown, proc, logger })
  return { proc, logger, shutdown }
}

describe('installProcessHandlers', () => {
  it('unhandledRejection: loguea con el stack y NO cierra el proceso', () => {
    const { proc, logger, shutdown } = setup()
    proc.emit('unhandledRejection', new Error('falló el aviso'), Promise.resolve())
    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error.mock.calls[0][0]).toMatch(/unhandledRejection.*falló el aviso/s)
    expect(logger.error.mock.calls[0][0]).toMatch(/processHandlers\.test\.js/) // trae el stack
    expect(shutdown).not.toHaveBeenCalled()
  })

  it('unhandledRejection con un valor que no es Error también se loguea', () => {
    const { proc, logger } = setup()
    proc.emit('unhandledRejection', { code: 'X' })
    expect(logger.error.mock.calls[0][0]).toContain('valor no-Error: {"code":"X"}')
  })

  it('uncaughtException: loguea y cierra en orden con código 1', () => {
    const { proc, logger, shutdown } = setup()
    proc.emit('uncaughtException', new TypeError('x is undefined'), 'uncaughtException')
    expect(logger.error.mock.calls[0][0]).toMatch(/uncaughtException.*cerrando.*TypeError: x is undefined/s)
    expect(shutdown).toHaveBeenCalledWith('uncaughtException', 1)
  })

  it('si el logger falla, igual cierra', () => {
    const proc = new EventEmitter()
    const shutdown = jest.fn()
    installProcessHandlers({ shutdown, proc, logger: { error: () => { throw new Error('stdout roto') } } })
    expect(() => proc.emit('unhandledRejection', new Error('a'))).not.toThrow()
    proc.emit('uncaughtException', new Error('b'))
    expect(shutdown).toHaveBeenCalledWith('uncaughtException', 1)
  })

  it('describe no rompe con valores circulares', () => {
    const circ = {}; circ.self = circ
    expect(describeErr(circ)).toMatch(/^valor no-Error: /)
  })
})
