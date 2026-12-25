// Texto para copiar (script, link) con su botón "Copiar". Usado en
// Configuración → Sitio web.
export default function CopyBox({ text, copied, onCopy }) {
  return (
    <div className="flex items-start gap-2">
      <code className="flex-1 min-w-0 text-[11px] px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 break-all select-all whitespace-pre-wrap">
        {text}
      </code>
      <button type="button" onClick={onCopy} className="shrink-0 text-xs px-2.5 py-2 rounded-lg bg-primary-50 dark:bg-primary-900/20 text-primary-700 dark:text-primary-400 hover:bg-primary-100 font-medium">
        {copied ? 'Copiado' : 'Copiar'}
      </button>
    </div>
  )
}
