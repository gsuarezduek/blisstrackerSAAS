// Cola de PDF (auditoría 8.6): un render a la vez, en orden de llegada. Es justa
// entre clientes PORQUE las tandas (zip de facturas, mail con varias facturas,
// PDF público de informes) encolan de a un PDF por vez (await dentro del loop):
// cada pedido nuevo entra detrás del render en curso, no detrás de toda la tanda.
// Si alguien encola una tanda en paralelo (Promise.all), esto se rompe: el test
// de abajo lo deja dicho.
const log = []
jest.mock('puppeteer-core', () => ({
  launch: jest.fn(async () => {
    let target
    return {
      newPage: async () => ({
        emulateMediaType: async () => {},
        goto: async (url) => { target = url },
        waitForFunction: async () => {},
        evaluate: async () => null,
        pdf: async () => { await new Promise(r => setTimeout(r, 2)); log.push(target); return Buffer.from(target) },
      }),
      close: async () => {},
    }
  }),
}))

process.env.CHROME_PATH = '/fake/chrome'
const { renderUrlToPdf, PdfRenderError } = require('../../src/services/pdfRenderer.service')
const puppeteer = require('puppeteer-core')

beforeEach(() => { log.length = 0 })

describe('cola de PDF', () => {
  test('una tanda que encola de a uno no frena a los demás', async () => {
    const zip = (async () => {
      for (let i = 1; i <= 4; i++) await renderUrlToPdf(`zip-${i}`)
    })()
    await new Promise(r => setTimeout(r, 1)) // el zip ya arrancó
    const single = renderUrlToPdf('suelta')
    await Promise.all([zip, single])
    // La suelta espera, como mucho, el render en curso del zip.
    expect(log.indexOf('suelta')).toBeLessThanOrEqual(2)
    expect(log).toHaveLength(5)
  })

  test('un render a la vez, en orden de llegada', async () => {
    await Promise.all(['a', 'b', 'c'].map(u => renderUrlToPdf(u)))
    expect(log).toEqual(['a', 'b', 'c'])
  })

  test('un render que falla no traba la cola y se informa como PdfRenderError', async () => {
    puppeteer.launch.mockRejectedValueOnce(new Error('chromium no arrancó'))
    const bad = renderUrlToPdf('mal')
    const next = renderUrlToPdf('bien')
    await expect(bad).rejects.toBeInstanceOf(PdfRenderError)
    await expect(next).resolves.toEqual(Buffer.from('bien'))
  })
})
