// Genera los íconos de redes de Mailing: frontend/public/mail-icons/<estilo>/<red>.png
// (círculo + glifo blanco, 96 px que el mail muestra a 32). Ver docs/claude/mailing.md
// "Redes y pie de marca". Corre UNA vez, a mano, cuando se suma una red o un estilo:
// los mails ya enviados apuntan a esos archivos, así que los existentes no se renombran.
//
// Las dependencias no están en el repo (no hacen falta en runtime). Desde una carpeta temporal:
//   npm i simple-icons @resvg/resvg-js
//   NODE_PATH=$PWD/node_modules node <repo>/backend/scripts/gen-mail-icons.js <repo>/frontend/public/mail-icons
const fs = require('fs')
const path = require('path')
const si = require('simple-icons')
const { Resvg } = require('@resvg/resvg-js')

const out = process.argv[2]
const SIZE = 96 // se muestran a 32px: 3x para pantallas retina

const LINKEDIN_IN = 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452z'

const fill = d => `<path d="${d}" fill="#fff"/>`
const stroke = inner => `<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`

const NETWORKS = {
  instagram: { color: '#E4405F', glyph: fill(si.siInstagram.path) },
  facebook:  { color: '#1877F2', glyph: fill(si.siFacebook.path) },
  linkedin:  { color: '#0A66C2', glyph: fill(LINKEDIN_IN) },
  tiktok:    { color: '#000000', glyph: fill(si.siTiktok.path) },
  youtube:   { color: '#FF0000', glyph: fill(si.siYoutube.path) },
  x:         { color: '#000000', glyph: fill(si.siX.path) },
  threads:   { color: '#000000', glyph: fill(si.siThreads.path) },
  whatsapp:  { color: '#25D366', glyph: fill(si.siWhatsapp.path) },
  pinterest: { color: '#BD081C', glyph: fill(si.siPinterest.path) },
  website:   { color: '#374151', glyph: stroke('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>') },
  email:     { color: '#374151', glyph: stroke('<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>') },
}

const STYLES = {
  color: n => n.color,
  dark:  () => '#1F2937',
  gray:  () => '#9CA3AF',
}

for (const [style, bg] of Object.entries(STYLES)) {
  fs.mkdirSync(path.join(out, style), { recursive: true })
  for (const [key, n] of Object.entries(NETWORKS)) {
    // Glifo de 24 unidades centrado en un círculo de 48: ocupa la mitad.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="24" fill="${bg(n)}"/>` +
      `<g transform="translate(12 12)">${n.glyph}</g></svg>`
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: SIZE } }).render().asPng()
    fs.writeFileSync(path.join(out, style, `${key}.png`), png)
  }
}
console.log('ok')
