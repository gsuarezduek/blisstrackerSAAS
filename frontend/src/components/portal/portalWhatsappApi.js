// Llamadas del WhatsApp del portal del cliente: axios crudo con el JWT del
// portal (nunca api/client.js, que manda el JWT del equipo; ver
// PortalLoginGate.jsx). Un 401, o un 403 CONTACT_REQUIRED (token viejo sin
// contacto), pide volver a ingresar.
import axios from 'axios'

const API = import.meta.env.VITE_API_URL || ''

export function portalWhatsappApi(slug, token, requireReauth) {
  const base = `${API}/api/public/client-portal/${slug}/whatsapp`
  const headers = { Authorization: `Bearer ${token}` }
  async function call(method, path = '', { data, params } = {}) {
    try {
      const res = await axios({ method, url: `${base}${path}`, headers, data, params })
      return res.data
    } catch (err) {
      const status = err.response?.status
      if (status === 401 || err.response?.data?.code === 'CONTACT_REQUIRED') requireReauth?.()
      throw err
    }
  }
  return {
    get: (path, params) => call('get', path, { params }),
    post: (path, data) => call('post', path, { data }),
    put: (path, data) => call('put', path, { data }),
    patch: (path, data) => call('patch', path, { data }),
    del: path => call('delete', path),
    upload: (path, file) => {
      const form = new FormData()
      form.append('file', file)
      return call('post', path, { data: form })
    },
  }
}

/** Una URL del backend (los adjuntos vienen como /api/public/...). */
export function apiUrl(path) {
  return path?.startsWith('/') ? `${API}${path}` : path
}

export function errorMessage(err, fallback) {
  return err?.response?.data?.error || fallback
}
