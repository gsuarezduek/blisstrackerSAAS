const prisma = require('../../lib/prisma')
const { activeAccount } = require('../../lib/whatsappScope')
const { isFlagEnabledForWorkspace } = require('../../lib/featureFlags')
const { normalizeClickParams, hostOf } = require('../../lib/whatsappAttribution')
const { recordClick, buildWhatsappUrl } = require('../../services/whatsappAttribution.service')

// Previsualizadores de links y crawlers: siguen el redirect pero no son una
// persona por escribir — no se guarda el clic (inflaría "clics" y gastaría códigos).
const BOT_UA_RE = /bot|crawl|spider|slurp|facebookexternalhit|facebot|preview|embedly|headless|lighthouse/i

/**
 * Resuelve workspace + cuenta de WhatsApp a partir del slug. null si el
 * workspace no existe, no tiene el módulo de WhatsApp habilitado o no conectó
 * un número.
 */
async function resolveTarget(slug) {
  if (!slug || !/^[a-z0-9-]{1,63}$/.test(slug)) return null
  const workspace = await prisma.workspace.findUnique({
    where: { slug },
    select: { id: true, disabledFeatureKeys: true },
  })
  if (!workspace) return null
  const flag = await prisma.featureFlag.findUnique({ where: { key: 'whatsapp' } })
  const disabledKeys = JSON.parse(workspace.disabledFeatureKeys ?? '[]')
  if (!isFlagEnabledForWorkspace(flag, workspace.id, disabledKeys)) return null
  // El link de seguimiento es del número de Ventas (lib/whatsappScope.js).
  const account = await activeAccount(workspace.id, null, {
    select: { id: true, displayPhoneNumber: true, clickToChatPhone: true, clickToChatMessage: true },
  })
  if (!account) return null
  return { workspace, account }
}

function notAvailable(res) {
  res.set('Cache-Control', 'no-store')
  return res.status(404).type('text/plain; charset=utf-8').send('Este link de WhatsApp no está disponible.')
}

/**
 * GET /api/public/wa/:slug?utm_source=&utm_medium=&utm_campaign=&gclid=&fbclid=&referrer=&landing=&msg=
 * Sin auth. Guarda el clic con todo lo que se sabe de la visita, genera un
 * código corto y redirige a wa.me con el mensaje configurado + "(ref: CÓDIGO)".
 * Cuando el contacto manda ese mensaje, el webhook vincula la conversación con
 * el clic (services/whatsappAttribution.service.js).
 *
 * `referrer`/`landing` los manda el snippet (primera visita de la sesión). Sin
 * snippet (link pegado a mano en un botón), la página de aterrizaje es el header
 * Referer: la página donde estaba el botón.
 */
async function redirectToWhatsapp(req, res, next) {
  try {
    const target = await resolveTarget(req.params.slug)
    if (!target) return notAvailable(res)

    const userAgent = req.get('user-agent') || ''
    let code = null
    if (!BOT_UA_RE.test(userAgent)) {
      const params = normalizeClickParams(req.query)
      const headerReferer = req.get('referer') || null
      if (!params.landingPage && headerReferer) params.landingPage = headerReferer.slice(0, 1000)
      // Un referrer que es el propio sitio no dice de dónde vino la visita.
      if (params.referrer && params.landingPage && hostOf(params.referrer) === hostOf(params.landingPage)) {
        params.referrer = null
      }
      const click = await recordClick({ workspaceId: target.workspace.id, params, userAgent })
      code = click.code
    }

    const url = buildWhatsappUrl(target.account, code, req.query.msg)
    if (!url) return notAvailable(res)
    res.set('Cache-Control', 'no-store')
    res.set('Referrer-Policy', 'no-referrer')
    return res.redirect(302, url)
  } catch (err) { next(err) }
}

function endpointBase(req) {
  const base = (process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
  return `${base}/api/public/wa/${req.params.slug}`
}

/**
 * GET /api/public/wa/:slug/snippet.js
 * Script para pegar en el sitio del cliente (`<script src="…/snippet.js" async></script>`):
 * guarda en sessionStorage los UTM, ids de clic (gclid/gbraid/wbraid/fbclid),
 * el referrer externo y la página de aterrizaje de la PRIMERA visita de la
 * sesión, y reescribe todo link a WhatsApp (wa.me, api.whatsapp.com o con el
 * atributo `data-bt-whatsapp`) para que pase por el link de seguimiento. Si el
 * link original traía `?text=`, ese texto se respeta (viaja como `msg`).
 * También expone `window.BlissTrackerWhatsapp.url(texto?)` para botones armados por JS.
 *
 * Además completa los campos ocultos del formulario de contacto (inputs con
 * name utm_*, gclid, gbraid, wbraid, fbclid, bt_referrer, bt_landing) con los
 * mismos datos de la primera visita, para que el intake del formulario
 * (publicLeadIntake.controller.js) atribuya el lead. Solo los que estén vacíos.
 * Sin WhatsApp disponible se sirve solo esta parte (`endpoint` null).
 */
async function snippet(req, res, next) {
  try {
    const target = await resolveTarget(req.params.slug)
    res.type('application/javascript; charset=utf-8')
    res.set('Cache-Control', 'public, max-age=3600')
    // Cargado desde otro dominio (el sitio del cliente): el CORP same-origin de
    // helmet lo bloquearía.
    res.set('Cross-Origin-Resource-Policy', 'cross-origin')
    if (target) return res.send(buildSnippet(endpointBase(req)))
    // Sin WhatsApp (módulo apagado o sin número), el script igual sirve para
    // completar los campos ocultos del formulario de contacto: solo esa parte.
    const exists = /^[a-z0-9-]{1,63}$/.test(req.params.slug || '')
      && await prisma.workspace.findUnique({ where: { slug: req.params.slug }, select: { id: true } })
    if (!exists) return res.send('/* BlissTracker: workspace no disponible */')
    res.send(buildSnippet(null))
  } catch (err) { next(err) }
}

function buildSnippet(endpoint) {
  return `/* BlissTracker — atribución de WhatsApp y del formulario web */
(function () {
  if (window.BlissTrackerWhatsapp) return;
  var ENDPOINT = ${JSON.stringify(endpoint)};
  var FORM_FIELDS = { bt_referrer: 'referrer', bt_landing: 'landing' };
  var KEY = 'bt_wa_attr';
  var PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'fbclid'];
  var WA_RE = /^(https?:)?\\/\\/(wa\\.me|api\\.whatsapp\\.com|web\\.whatsapp\\.com)\\//i;

  function read() { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { return null; } }
  function save(v) { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch (e) {} }
  function externalReferrer() {
    var r = document.referrer;
    if (!r) return '';
    try { return new URL(r).hostname === location.hostname ? '' : r; } catch (e) { return ''; }
  }

  var data = read();
  if (!data) {
    var q = new URLSearchParams(location.search);
    data = {};
    for (var i = 0; i < PARAMS.length; i++) { var v = q.get(PARAMS[i]); if (v) data[PARAMS[i]] = v; }
    data.referrer = externalReferrer();
    data.landing = location.href.split('#')[0];
    save(data);
  }

  function textOf(href) {
    if (!href) return '';
    try { return new URL(href, location.href).searchParams.get('text') || ''; } catch (e) { return ''; }
  }
  function buildUrl(originalHref) {
    var q = new URLSearchParams();
    for (var k in data) { if (data[k]) q.set(k, data[k]); }
    var msg = textOf(originalHref);
    if (msg) q.set('msg', msg);
    return ENDPOINT + '?' + q.toString();
  }
  function isWhatsappLink(a) {
    if (a.hasAttribute('data-bt-whatsapp') || a.hasAttribute('data-bt-wa-original')) return true;
    var h = a.getAttribute('href') || '';
    return WA_RE.test(h) || /^whatsapp:/i.test(h);
  }
  function rewrite(a) {
    if (!a.hasAttribute('data-bt-wa-original')) a.setAttribute('data-bt-wa-original', a.getAttribute('href') || '');
    a.setAttribute('href', buildUrl(a.getAttribute('data-bt-wa-original')));
  }
  function scan() {
    var links = document.querySelectorAll('a[href], a[data-bt-whatsapp]');
    for (var i = 0; i < links.length; i++) if (isWhatsappLink(links[i])) rewrite(links[i]);
  }

  // Campos ocultos del formulario de contacto: se completan solo si están vacíos
  // (un valor puesto por el propio sitio manda).
  function fillForm(root) {
    var names = PARAMS.concat(Object.keys(FORM_FIELDS));
    for (var i = 0; i < names.length; i++) {
      var value = data[FORM_FIELDS[names[i]] || names[i]];
      if (!value) continue;
      var inputs = (root || document).querySelectorAll('input[name="' + names[i] + '"]');
      for (var j = 0; j < inputs.length; j++) if (!inputs[j].value) inputs[j].value = value;
    }
  }
  function init() { fillForm(document); if (ENDPOINT) scan(); }

  // Formularios que aparecen después (popups): se completan al enviarlos.
  document.addEventListener('submit', function (e) { if (e.target && e.target.querySelectorAll) fillForm(e.target); }, true);
  if (ENDPOINT) {
    // Botones que aparecen después (popups, widgets): se reescriben al hacer clic.
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a') : null;
      if (a && isWhatsappLink(a)) rewrite(a);
    }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.BlissTrackerWhatsapp = {
    url: function (text) { return ENDPOINT ? buildUrl(text ? 'https://wa.me/?text=' + encodeURIComponent(text) : '') : null; },
    data: function () { return data; }
  };
})();
`
}

module.exports = { redirectToWhatsapp, snippet, buildSnippet, BOT_UA_RE }
