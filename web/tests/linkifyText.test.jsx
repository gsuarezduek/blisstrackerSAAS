import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { splitLinks } from '../lib/linkifyText.js'
import { LinkifiedText } from '../components/legal/LegalDocument.jsx'

// Los documentos legales (SuperAdmin → Legal) son texto plano: las URLs tienen que
// quedar como links (Google y YouTube piden "link to" sus políticas) sin que el
// contenido pase a interpretarse como HTML.
describe('splitLinks', () => {
  it('parte texto y URLs, sin la puntuación pegada al final', () => {
    expect(splitLinks('Ver https://www.youtube.com/t/terms. Y listo')).toEqual([
      { type: 'text', value: 'Ver ' },
      { type: 'link', value: 'https://www.youtube.com/t/terms' },
      { type: 'text', value: '. Y listo' },
    ])
  })

  it('respeta el ancla y el paréntesis de cierre que no es de la URL', () => {
    const parts = splitLinks('(https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes)')
    expect(parts[1]).toEqual({ type: 'link', value: 'https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes' })
    expect(parts[2]).toEqual({ type: 'text', value: ')' })
  })

  it('sin URLs devuelve el texto entero; vacío devuelve nada', () => {
    expect(splitLinks('sin links')).toEqual([{ type: 'text', value: 'sin links' }])
    expect(splitLinks('')).toEqual([])
  })
})

describe('LinkifiedText', () => {
  it('dibuja <a> que abren aparte y escapa cualquier HTML del contenido', () => {
    const html = renderToStaticMarkup(<LinkifiedText text={'<script>alert(1)</script> https://policies.google.com/privacy'} />)
    expect(html).toContain('<a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer"')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  it('no linkea javascript: ni otros esquemas', () => {
    const html = renderToStaticMarkup(<LinkifiedText text="javascript:alert(1) mailto:a@b.com" />)
    expect(html).not.toContain('<a')
  })
})
