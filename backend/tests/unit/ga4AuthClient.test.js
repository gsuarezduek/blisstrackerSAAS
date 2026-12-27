// services/googleAnalytics.service.js arma un OAuth2Client propio (google-auth-library
// del backend) y se lo pasa a BetaAnalyticsDataClient como `authClient`. Desde
// @google-analytics/data 7, el cliente de GA trae OTRA versión de google-auth-library
// (la de google-gax), así que el token cruza de una versión a la otra. Si una
// actualización rompe ese cruce, las llamadas a GA4 salen sin token y todo Analytics
// de Marketing falla con UNAUTHENTICATED, mientras el resto de los tests (que mockean
// a Google) sigue verde. Este test hace el cruce sin red.
const { OAuth2Client } = require('google-auth-library')

const gaxPath = require.resolve('google-gax', { paths: [require.resolve('@google-analytics/data')] })
const { GoogleAuth } = require(gaxPath)

function authorization(headers) {
  return typeof headers?.get === 'function' ? headers.get('authorization') : (headers?.Authorization ?? headers?.authorization)
}

describe('auth del cliente de GA4', () => {
  it('la GoogleAuth de google-gax usa el access token de nuestro OAuth2Client', async () => {
    const client = new OAuth2Client()
    client.setCredentials({ access_token: 'ya29.token-de-prueba' })

    const headers = await new GoogleAuth({ authClient: client }).getRequestHeaders('https://analyticsdata.googleapis.com/')

    expect(authorization(headers)).toBe('Bearer ya29.token-de-prueba')
  })
})
