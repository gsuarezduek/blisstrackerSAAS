import Link from 'next/link'
import BlissLogo from '@/components/BlissLogo'
import TrackedLink from '@/components/landing/TrackedLink'
import { LOGIN_URL, REGISTER_URL } from '@/lib/urls'

// BlissMKT es la agencia que hizo BlissTracker. La sección de abajo es para quien llega
// buscando una agencia y no un software: los links llevan UTM (el sitio de la agencia
// ve de dónde vino la visita) y el WhatsApp va con el mensaje ya escrito, por la misma razón.
const AGENCY_URL = 'https://blissmkt.ar/?utm_source=blisstracker&utm_medium=referral&utm_campaign=footer'
const AGENCY_WHATSAPP = 'https://wa.me/5492612531697?text=' + encodeURIComponent(
  'Hola! Los conocí por BlissTracker y quiero consultar por los servicios de la agencia.'
)
const AGENCY_SERVICES = [
  'Branding y diseño',
  'SEO / GEO',
  'Publicidad online',
  'Redes sociales',
  'Desarrollo web y software',
  'Agentes de venta con IA',
]

/**
 * Footer completo de la landing (el de las páginas secundarias es el de
 * ModuleLandingLayout, más chico). Markup puro: server component.
 */
export default function SiteFooter() {
  return (
    <footer className="bg-gray-950 border-t border-gray-800 text-gray-400">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-8">
          <div className="col-span-2 sm:col-span-1">
            <BlissLogo variant="lockup" dark className="h-8 w-auto mb-3" />
            <p className="text-xs text-gray-500 leading-relaxed">
              El sistema operativo de las agencias de marketing modernas.
              Hecho en Argentina 🇦🇷
            </p>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-300 mb-3">Producto</p>
            <ul className="space-y-2 text-sm">
              <li><Link href="/pricing" className="hover:text-white transition-colors">Pricing</Link></li>
              <li><Link href="/blog"    className="hover:text-white transition-colors">Blog</Link></li>
              <li><a href="#demo"        className="hover:text-white transition-colors">Ver demo</a></li>
              <li><a href="#testimonios" className="hover:text-white transition-colors">Testimonios</a></li>
              <li><a href="#faq"         className="hover:text-white transition-colors">FAQ</a></li>
            </ul>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-300 mb-3">Soluciones</p>
            <ul className="space-y-2 text-sm">
              <li><Link href="/soluciones/marketing" className="hover:text-white transition-colors">Marketing</Link></li>
              <li><Link href="/soluciones/eos"       className="hover:text-white transition-colors">EOS / Traction</Link></li>
              <li><Link href="/soluciones/ventas"    className="hover:text-white transition-colors">Ventas (CRM)</Link></li>
              <li><Link href="/contacto"             className="hover:text-white transition-colors">Contacto</Link></li>
            </ul>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-300 mb-3">Legal</p>
            <ul className="space-y-2 text-sm">
              <li><Link href="/condiciones"    className="hover:text-white transition-colors">Condiciones de uso</Link></li>
              <li><Link href="/privacidad"     className="hover:text-white transition-colors">Política de privacidad</Link></li>
              <li><Link href="/eliminar-datos" className="hover:text-white transition-colors">Eliminar mis datos</Link></li>
              <li><a href={LOGIN_URL}          className="hover:text-white transition-colors">Iniciar sesión</a></li>
              <li><a href={REGISTER_URL}       className="hover:text-white transition-colors">Crear cuenta</a></li>
            </ul>
          </div>
        </div>

        <section
          aria-labelledby="footer-blissmkt"
          className="mt-12 rounded-2xl border border-gray-800 bg-gray-900/60 p-6 sm:p-8 grid gap-6 md:grid-cols-[1fr_auto] md:items-center"
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary-400 mb-2">Hecho por BlissMKT</p>
            <p id="footer-blissmkt" className="text-lg sm:text-xl font-semibold text-white mb-2">
              ¿Buscás una agencia de marketing para tu empresa?
            </p>
            <p className="text-sm text-gray-400 leading-relaxed max-w-2xl">
              BlissTracker lo creó <strong className="text-gray-200 font-medium">BlissMKT</strong>, una agencia de
              marketing digital, publicidad y diseño web de Mendoza que acompaña marcas de toda Argentina y
              Latinoamérica desde 2009. El mismo equipo que trabaja con este sistema todos los días puede hacer
              crecer tu marca.
            </p>
            <ul className="mt-4 flex flex-wrap gap-2" aria-label="Servicios de BlissMKT">
              {AGENCY_SERVICES.map(s => (
                <li key={s} className="text-xs text-gray-300 border border-gray-700 rounded-full px-3 py-1">{s}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col sm:flex-row md:flex-col gap-3 md:min-w-[220px]">
            <TrackedLink
              href={AGENCY_URL}
              event="landing_cta_click"
              params={{ location: 'footer_blissmkt_site' }}
              target="_blank"
              rel="noopener"
              className="text-center bg-white hover:bg-gray-100 text-gray-900 text-sm font-semibold px-5 py-3 rounded-xl transition-colors"
            >
              Conocé BlissMKT ↗
            </TrackedLink>
            <TrackedLink
              href={AGENCY_WHATSAPP}
              event="landing_cta_click"
              params={{ location: 'footer_blissmkt_whatsapp' }}
              target="_blank"
              rel="noopener"
              className="text-center border border-gray-700 hover:border-gray-500 text-gray-200 hover:text-white text-sm font-medium px-5 py-3 rounded-xl transition-colors"
            >
              Escribinos por WhatsApp
            </TrackedLink>
            <a href="mailto:hola@blissmkt.ar" className="text-center text-xs text-gray-500 hover:text-gray-300 transition-colors">
              hola@blissmkt.ar
            </a>
          </div>
        </section>

        <div className="border-t border-gray-800 mt-10 pt-6 flex items-center justify-center text-xs text-gray-500">
          <span>&copy; {new Date().getFullYear()} BlissTracker — Todos los derechos reservados</span>
        </div>
      </div>
    </footer>
  )
}
