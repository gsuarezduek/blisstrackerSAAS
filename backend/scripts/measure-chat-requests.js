/**
 * Auditoría 7.1 / 7.6 — cuántos pedidos HTTP genera UN mensaje del chat.
 *
 * Solo local. Abre N pestañas de Chrome (una persona distinta en cada una, cada
 * una en su propio contexto, como en máquinas distintas): las primeras
 * `--viewing` miran #general y el resto está en el Dashboard. Deja que todo se
 * asiente, manda un mensaje a #general por la API con otra persona (sin pestaña)
 * y cuenta los pedidos que hace cada pestaña al backend en los segundos
 * siguientes, agrupados por endpoint.
 *
 * Requisitos: backend en :3001 y frontend (vite) en :5173 contra la base LOCAL
 * sembrada (workspace `bliss`, admin@blissmkt.ar / admin123). Crea —una sola
 * vez— usuarios `medicion-N@local.test` en ese workspace. Se niega a correr si la
 * base no es local.
 *
 * Uso:
 *   node scripts/measure-chat-requests.js [--tabs=4] [--viewing=2] [--wait=5000] [--messages=1]
 */
require('dotenv').config()
const bcrypt = require('bcryptjs')
const puppeteer = require('puppeteer-core')
const prisma = require('../src/lib/prisma')
const { signSessionToken } = require('../src/lib/sessionToken')

const API = 'http://localhost:3001/api'
const APP = 'http://bliss.localhost:5173'
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PASSWORD = 'medicion123'

const arg = (name, def) => Number(process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? def)
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function api(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Workspace': 'bliss', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`)
  return res.json()
}

async function ensureUsers(n) {
  const ws = await prisma.workspace.findUnique({ where: { slug: 'bliss' } })
  if (!ws) throw new Error('No existe el workspace bliss: correr el seed')
  const hash = await bcrypt.hash(PASSWORD, 10)
  const people = []
  for (let i = 1; i <= n; i++) {
    const email = `medicion-${i}@local.test`
    const user = await prisma.user.upsert({
      where: { email },
      update: { password: hash },
      create: { email, password: hash, name: `Medición ${i}`, emailVerified: true },
    })
    const member = await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: ws.id, userId: user.id } },
      update: { active: true },
      create: { workspaceId: ws.id, userId: user.id, role: 'member', teamRole: '' },
    })
    // Token firmado acá (no por /auth/login, que tiene rate limit).
    people.push({ email, token: signSessionToken(user, member, ws) })
  }
  return { ws, people }
}

async function adminToken(ws) {
  const user = await prisma.user.findUnique({ where: { email: 'admin@blissmkt.ar' } })
  const member = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: ws.id, userId: user.id } } })
  return signSessionToken(user, member, ws)
}

function bucket(url) {
  return url.replace(API, '').replace(/\?.*$/, '').replace(/\/\d+(?=\/|$)/g, '/:id')
}

async function main() {
  const host = new URL(process.env.DATABASE_URL).hostname
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error(`La base no es local (${host}): no se corre.`)

  const tabs = arg('tabs', 4)
  const viewing = arg('viewing', 2)
  const wait = arg('wait', 5000)
  const messages = arg('messages', 1)

  const { ws, people } = await ensureUsers(tabs)
  const sender = { token: await adminToken(ws) }
  const channels = await api('/chat/channels', { token: sender.token })
  const general = channels.find(c => c.kind === 'general')
  if (!general) throw new Error('No hay #general')

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const counts = []
  try {
    for (let i = 0; i < tabs; i++) {
      const { token, email } = people[i]
      const ctx = await browser.createBrowserContext()
      const page = await ctx.newPage()
      await page.setViewport({ width: 1400, height: 900 })
      const tally = { total: 0, byEndpoint: {} }
      counts.push({ who: email, where: i < viewing ? '#general' : 'Dashboard', tally, counting: false })
      page.on('request', req => {
        const c = counts[i]
        if (!c.counting || !req.url().startsWith(API) || req.method() === 'OPTIONS') return
        const key = `${req.method()} ${bucket(req.url())}`
        c.tally.total++
        c.tally.byEndpoint[key] = (c.tally.byEndpoint[key] || 0) + 1
      })
      await page.goto(`${APP}/login`, { waitUntil: 'domcontentloaded' })
      await page.evaluate(t => { localStorage.setItem('token', t); localStorage.setItem('workspaceSlug', 'bliss') }, token)
      await page.goto(i < viewing ? `${APP}/chat/general` : `${APP}/`, { waitUntil: 'networkidle2', timeout: 60000 })
    }
    await sleep(4000) // que terminen las cargas iniciales y se conecten los sockets
    counts.forEach(c => { c.counting = true })

    for (let m = 0; m < messages; m++) {
      await api(`/chat/channels/${general.id}/messages`, { token: sender.token, method: 'POST', body: { content: `medición ${new Date().toISOString()}` } })
      await sleep(300)
    }
    await sleep(wait)
    counts.forEach(c => { c.counting = false })
  } finally {
    await browser.close()
  }

  const total = counts.reduce((s, c) => s + c.tally.total, 0)
  console.log(`\nPestañas: ${tabs} (${viewing} mirando #general). Mensajes: ${messages}. Ventana: ${wait} ms.`)
  for (const c of counts) {
    console.log(`\n${c.who} (${c.where}): ${c.tally.total} pedidos`)
    for (const [k, v] of Object.entries(c.tally.byEndpoint).sort((a, b) => b[1] - a[1])) console.log(`  ${v.toString().padStart(3)}  ${k}`)
  }
  console.log(`\nTOTAL: ${total} pedidos por ${messages} mensaje(s) → ${(total / messages).toFixed(1)} por mensaje.`)
}

main().catch(err => { console.error(err); process.exitCode = 1 }).finally(() => prisma.$disconnect())
