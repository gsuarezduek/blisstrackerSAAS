// Espejo del catálogo de Finanzas del backend (backend/src/lib/financeCatalog.js).
// El frontend usa labels + colores para el render de badges/selects/filtros.
// Mantener en sync con el backend al agregar valores nuevos.
//
// Categorías/Cuentas/Items/Impuestos NO van acá: son catálogos editables por
// el usuario final (filas en DB), no enums cerrados de código.

export const ACCOUNT_TYPES = [
  { key: 'bank',          label: 'Banco' },
  { key: 'wallet',        label: 'Billetera' },
  { key: 'cash',          label: 'Caja' },
  { key: 'crypto_wallet', label: 'Wallet cripto' },
  { key: 'investment',    label: 'Cuenta de inversión' }, // broker, cuenta comitente
]

// Cómo cuenta la plata de una cuenta en Saldos (FinanceAccount.balanceGroup) —
// independiente del tipo: el tipo describe QUÉ es la cuenta, esto decide en
// qué total cae. 'investment' = largo plazo, va a "Inversión en <moneda>" y
// no se suma al disponible. Elegir el tipo 'investment' lo preselecciona
// (en el formulario), pero cualquier cuenta puede ser de inversión.
export const BALANCE_GROUPS = [
  { key: 'available',  label: 'Disponible' },
  { key: 'investment', label: 'Inversión' },
]

// Condición fiscal del EMISOR (FinanceIssuer.taxCondition) — mismo vocabulario
// que usa `arca.issue({ issuer: ... })` del SDK `facturas`.
export const ISSUER_TAX_CONDITIONS = [
  { key: 'responsable_inscripto', label: 'Responsable Inscripto' },
  { key: 'monotributo',           label: 'Monotributo' },
  { key: 'exento',                label: 'Exento' },
]

export const ISSUER_ENVIRONMENTS = [
  { key: 'test',       label: 'Homologación (test)' },
  { key: 'production', label: 'Producción' },
]

// Condición de IVA del RECEPTOR (FinanceItem.ivaCondition).
export const ITEM_IVA_CONDITIONS = [
  { key: 'responsable_inscripto', label: 'Responsable Inscripto' },
  { key: 'monotributo',           label: 'Monotributo' },
  { key: 'consumidor_final',      label: 'Consumidor Final' },
  { key: 'exento',                label: 'Exento' },
]

// Alícuotas que acepta ARCA para un emisor responsable_inscripto.
export const ARCA_VAT_RATES = [0, 2.5, 5, 10.5, 21, 27]

// Resultado de una emisión vía ARCA (FinanceInvoice.arcaStatus).
export const ARCA_STATUSES = [
  { key: 'authorized',    label: 'Autorizada',    color: 'green' },
  { key: 'rejected',      label: 'Rechazada',     color: 'red' },
  { key: 'indeterminate', label: 'A reconciliar', color: 'amber' },
  { key: 'conflict',      label: 'Conflicto',     color: 'amber' },
]

// FinanceInvoice.kind (Etapa 4) — 'invoice' es el comprobante normal.
export const INVOICE_KINDS = [
  { key: 'invoice',     label: 'Factura',          short: null },
  { key: 'credit_note', label: 'Nota de crédito',  short: 'NC' },
  { key: 'debit_note',  label: 'Nota de débito',   short: 'ND' },
]

export const CURRENCIES = [
  { key: 'ARS', label: 'Pesos' },
  { key: 'USD', label: 'Dólares' },
  { key: 'BTC', label: 'Bitcoin' },
]

export const MOVEMENT_TYPES = [
  { key: 'income',  label: 'Ingreso' },
  { key: 'expense', label: 'Egreso' },
]

export const TAX_APPLIES_TO = [
  { key: 'income',  label: 'Ingresos' },
  { key: 'expense', label: 'Egresos' },
  { key: 'both',    label: 'Ambos' },
]

export const TAX_BASE_TYPES = [
  { key: 'movement',  label: 'El movimiento' },
  { key: 'other_tax', label: 'Otro impuesto' },
]

export const PAYMENT_METHODS = [
  { key: 'transfer', label: 'Transferencia' },
  { key: 'check',    label: 'Cheque' },
]

export const ACCOUNT_APPLICATIONS = [
  { key: 'invoice',    label: 'Factura' },
  { key: 'on_account', label: 'A cuenta' },
  { key: 'no_effect',  label: 'No afecta la cuenta' },
]

export const CHECK_STATUSES = [
  { key: 'pending',  label: 'Pendiente',  color: 'orange' },
  { key: 'credited', label: 'Acreditado', color: 'green' },
  { key: 'rejected', label: 'Rechazado',  color: 'red' },
]

export const TRANSFER_REASONS = [
  { key: 'buy_usd',           label: 'Compra de dólares' },
  { key: 'sell_usd',          label: 'Venta de dólares' },
  { key: 'fund_contribution', label: 'Aporte a fondo' },
  { key: 'fund_redemption',   label: 'Rescate de fondo' },
  { key: 'account_transfer',  label: 'Transferencia entre cuentas' },
]

// Estado de factura: lo calcula el backend (nunca persistido), acá solo labels/colores.
export const INVOICE_STATUSES = [
  { key: 'paid',     label: 'Pagada',    color: 'green' },
  { key: 'partial',  label: 'Parcial',   color: 'amber' },
  { key: 'overdue',  label: 'Vencida',   color: 'red' },
  { key: 'pending',  label: 'Pendiente', color: 'gray' },
  { key: 'rejected', label: 'Rechazada', color: 'red' },
  { key: 'cancelled', label: 'Anulada', color: 'blue' }, // con nota de crédito
]

export const CUSTOMER_STATUSES = [
  { key: 'overdue', label: 'Vencido',  color: 'red' },
  { key: 'pending', label: 'Pendiente', color: 'amber' },
  { key: 'current', label: 'Al día',   color: 'green' },
]

export const EXTRA_STATUSES = [
  { key: 'in_progress', label: 'En curso',  color: 'blue' },
  { key: 'finished',    label: 'Terminado',  color: 'amber' },
  { key: 'collected',   label: 'Cobrado',    color: 'green' },
]

export const NEXT_ACTION_RECURRENCES = [
  { key: 'once',    label: 'Una vez' },
  { key: 'monthly', label: 'Mensual' },
  { key: 'yearly',  label: 'Anual' },
]

export const TASK_ORIGIN_LABELS = {
  check:             'Cheque',
  invoice:           'Factura',
  extra:             'Extra',
  next_action:       'Recordatorio',
  check_rejected:    'Cheque',
  invoice_reconcile: 'ARCA',
  manual:            'Manual',
}

export const TASK_STATUSES = [
  { key: 'open',      label: 'Abierta' },
  { key: 'done',      label: 'Hecha' },
  { key: 'postponed', label: 'Pospuesta' },
]

function metaOf(list, key, fallbackLabel) {
  return list.find(x => x.key === key) || { key, label: fallbackLabel ?? key, color: 'gray' }
}

export function accountTypeLabel(key)        { return metaOf(ACCOUNT_TYPES, key).label }
export function balanceGroupLabel(key)       { return metaOf(BALANCE_GROUPS, key || 'available').label }
export function issuerTaxConditionLabel(key) { return metaOf(ISSUER_TAX_CONDITIONS, key).label }
export function issuerEnvironmentLabel(key)  { return metaOf(ISSUER_ENVIRONMENTS, key).label }
export function itemIvaConditionLabel(key)   { return key ? metaOf(ITEM_IVA_CONDITIONS, key).label : '—' }

// Acepta un CUIT con o sin guiones ("20323156426" o "20-32315642-6") y lo
// formatea solo — mismo helper que `normalizeCuit` del backend
// (controllers/finanzas/_shared.js), no hace falta tipear los guiones.
export function normalizeCuit(raw) {
  const trimmed = String(raw || '').trim()
  if (/^\d{2}-\d{8}-\d$/.test(trimmed)) return trimmed
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length === 11) return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`
  return trimmed
}
export function currencyLabel(key)           { return metaOf(CURRENCIES, key).label }
export function taxBaseTypeLabel(key)        { return metaOf(TAX_BASE_TYPES, key).label }
export function paymentMethodLabel(key)      { return metaOf(PAYMENT_METHODS, key).label }
export function accountApplicationLabel(key) { return metaOf(ACCOUNT_APPLICATIONS, key).label }
export function checkStatusMeta(key)         { return metaOf(CHECK_STATUSES, key) }
export function transferReasonLabel(key)     { return metaOf(TRANSFER_REASONS, key).label }
export function isFundTransferReason(key)    { return key === 'fund_contribution' || key === 'fund_redemption' }
export function invoiceStatusMeta(key)       { return metaOf(INVOICE_STATUSES, key) }
export function arcaStatusMeta(key)          { return metaOf(ARCA_STATUSES, key) }
export function invoiceKindMeta(key)         { return metaOf(INVOICE_KINDS, key) }
export function customerStatusMeta(key)      { return metaOf(CUSTOMER_STATUSES, key) }
export function extraStatusMeta(key)         { return metaOf(EXTRA_STATUSES, key) }
export function taskOriginLabel(key)         { return TASK_ORIGIN_LABELS[key] || key || '—' }

// Factura asociada a un cheque: la vinculada al cobro (cliente con cuenta
// corriente, movement.invoice) o el N° tipeado a mano (item sin cuenta).
export function checkInvoiceLabel(check, movement) {
  return movement?.invoice?.number || check?.invoiceNumber || null
}

// Un pago entregado en varios cheques (`paymentGroupChecks`, lo suma
// GET /checks): "cheque 2 de 3". null si el cheque fue solo.
export function checkGroupLabel(check) {
  const group = check?.paymentGroupChecks
  if (!group || group.length < 2) return null
  const index = group.findIndex(c => c.id === check.id)
  return index >= 0 ? `cheque ${index + 1} de ${group.length}` : null
}

// Facturas a las que se le puede aplicar un cobro: un comprobante normal (una
// nota de crédito/débito no se cobra — corrige otra factura) que ARCA no
// rechazó ni anuló una nota de crédito. Mismo criterio que
// `resolveMovementFields` en el backend, que rechaza las otras con 400.
export function isCollectableInvoice(inv) {
  return (!inv.kind || inv.kind === 'invoice') && inv.arcaStatus !== 'rejected' && inv.status !== 'cancelled'
}

// Cuánto se le puede aplicar a una factura. `ownAmount` es lo que el
// movimiento que se está editando ya le aplica: se le devuelve al pendiente
// (mismo criterio que `excludeMovementId` en el backend), si no la factura que
// ese mismo ingreso paga aparecería en 0 y no se podría ni reelegir. Lo que
// anuló una nota de crédito (`credited`, lo calcula el backend) no se cobra.
export function invoiceHeadroom(inv, ownAmount = 0) {
  return Number(inv.amount) - Number(inv.credited || 0) - Number(inv.collected) + Number(ownAmount || 0)
}

// Para el panel "Historial" global (Configuración) — espejo de
// AUDIT_ENTITY_TYPES/AUDIT_ACTIONS del backend (financeCatalog.js).
const AUDIT_ENTITY_TYPE_LABELS = {
  account: 'Cuenta', issuer: 'Emisor', tax: 'Impuesto', category: 'Categoría', item: 'Item',
  movement: 'Movimiento', transfer: 'Transferencia', check: 'Cheque', fundValuation: 'Valuación de fondo',
  invoice: 'Factura', extra: 'Extra', nextAction: 'Próxima acción', task: 'Tarea', adjustment: 'Ajuste de saldo',
  cardStatement: 'Resumen de tarjeta',
}
const AUDIT_ACTION_META = {
  create:  { label: 'Creó', color: 'green' },
  update:  { label: 'Editó', color: 'blue' },
  delete:  { label: 'Eliminó', color: 'red' },
  restore: { label: 'Restauró', color: 'amber' },
}
export function auditEntityTypeLabel(key) { return AUDIT_ENTITY_TYPE_LABELS[key] || key || '—' }
export function auditActionMeta(key)      { return AUDIT_ACTION_META[key] || { label: key || '—', color: 'gray' } }

// Clases Tailwind por color de badge — misma paleta que components/ventas/salesCatalog.js.
export const STATUS_BADGE = {
  gray:   'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200',
  orange: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300',
  blue:   'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  amber:  'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  green:  'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  red:    'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
}

// Totales de una lista de facturas, por moneda (no se mezclan ARS y USD). Mismo
// criterio que el "facturado" de un cliente (signedAmount en
// customers.controller.js): la nota de crédito resta, la de débito suma, y un
// comprobante RECHAZADO por ARCA no pesa — nunca existió legalmente. Se suma en
// centavos para que cientos de montos con 2 decimales no acumulen error de float.
export function invoiceTotals(invoices) {
  const byCurrency = {}
  let rejected = 0
  for (const inv of invoices || []) {
    if (inv.arcaStatus === 'rejected') { rejected++; continue }
    const cur = inv.currency || 'ARS'
    const t = byCurrency[cur] || (byCurrency[cur] = { invoiced: 0, credit: 0, debit: 0, count: 0 })
    const cents = Math.round(Number(inv.amount) * 100)
    if (inv.kind === 'credit_note') t.credit += cents
    else if (inv.kind === 'debit_note') t.debit += cents
    else t.invoiced += cents
    t.count++
  }
  const currencies = Object.entries(byCurrency).map(([currency, t]) => ({
    currency, count: t.count,
    invoiced: t.invoiced / 100, credit: t.credit / 100, debit: t.debit / 100,
    net: (t.invoiced + t.debit - t.credit) / 100,
  }))
  return { currencies, rejected }
}
