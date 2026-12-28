// Planes de precio de una propuesta tal como los edita una persona (PATCH de la propuesta y
// carga del PDF final): `services` de cada plan viaja ya resuelto como [{ name, description }].
function sanitizePlans(plans) {
  return plans.map((p, i) => {
    const priceNum = p?.price === '' || p?.price == null ? null : Number(p.price)
    return {
      label: typeof p?.label === 'string' && p.label.trim() ? p.label.trim() : `Plan ${i + 1}`,
      price: Number.isFinite(priceNum) ? priceNum : null,
      currency: typeof p?.currency === 'string' && p.currency.trim() ? p.currency.trim() : 'ARS',
      plusIva: p?.plusIva === true,
      services: Array.isArray(p?.services) ? p.services.filter(s => s && typeof s.name === 'string').map(s => ({ name: s.name, description: s.description ?? null })) : [],
    }
  })
}

/** Unión de nombres de servicios de todos los planes (`Proposal.services`). */
function serviceNamesOf(plans) {
  return [...new Set(plans.flatMap(p => p.services.map(s => s.name)))]
}

module.exports = { sanitizePlans, serviceNamesOf }
