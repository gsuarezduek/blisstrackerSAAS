// Todo paquete que el código de producción (src/, prisma/seeds, scripts/) carga con
// require() tiene que estar en "dependencies" del package.json. Si llega solo como
// dependencia de otro paquete, funciona hasta que ese otro deja de traerlo: pasó con
// `svix`, que venía con `resend` y desapareció al actualizar `resend` (auditoría 9.5).
// Railway instala sin devDependencies, así que uno declarado solo ahí también rompe.
const fs = require('fs')
const path = require('path')
const { builtinModules } = require('module')

const ROOT = path.join(__dirname, '..', '..')
const pkg = require(path.join(ROOT, 'package.json'))
const DIRS = ['src', 'prisma/seeds', 'scripts']
// Herramientas que se corren a mano con sus dependencias instaladas aparte (lo explica
// el encabezado de cada una): no corren en Railway ni en CI.
const STANDALONE = new Set(['scripts/gen-mail-icons.js'])

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(c?js)$/.test(ent.name)) out.push(p)
  }
  return out
}

function packageName(spec) {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:')) return null
  const parts = spec.split('/')
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  return builtinModules.includes(name) ? null : name
}

function requiredPackages() {
  const found = new Map()
  const re = /\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const dir of DIRS) {
    for (const file of walk(path.join(ROOT, dir))) {
      if (STANDALONE.has(path.relative(ROOT, file))) continue
      const src = fs.readFileSync(file, 'utf8')
      for (const m of src.matchAll(re)) {
        const name = packageName(m[1] || m[2])
        if (name && !found.has(name)) found.set(name, path.relative(ROOT, file))
      }
    }
  }
  return found
}

describe('dependencias declaradas', () => {
  test('todo paquete que carga el código de producción está en dependencies', () => {
    const deps = pkg.dependencies || {}
    const missing = [...requiredPackages()]
      .filter(([name]) => !deps[name])
      .map(([name, file]) => `${name} (lo usa ${file})`)
    expect(missing).toEqual([])
  })

  test('el detector reconoce paquetes con scope, subrutas y descarta los nativos', () => {
    expect(packageName('@sentry/node')).toBe('@sentry/node')
    expect(packageName('@aws-sdk/client-s3/dist')).toBe('@aws-sdk/client-s3')
    expect(packageName('date-fns/locale')).toBe('date-fns')
    expect(packageName('fs')).toBeNull()
    expect(packageName('node:crypto')).toBeNull()
    expect(packageName('./lib/prisma')).toBeNull()
  })
})
