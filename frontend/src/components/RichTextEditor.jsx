/**
 * RichTextEditor — editor WYSIWYG reutilizable basado en Tiptap.
 * Usado en ReportViewer y AutosaveNotes (la Situación de la cuenta pasó a CollaborativeRichTextEditor).
 *
 * Props:
 *   defaultContent  — HTML inicial (string)
 *   onChange(html)  — callback en cada cambio (opcional)
 *   minHeight       — altura mínima del área de texto (px, default 140)
 *   placeholder     — texto placeholder cuando está vacío
 *   editable        — false = solo lectura (oculta la toolbar, atenúa, bloquea edición). default true
 */

import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import { TableKit } from '@tiptap/extension-table'
import Link from '@tiptap/extension-link'
import Highlight from '@tiptap/extension-highlight'
import { useEffect } from 'react'
import './situation-editor.css'
import { X } from 'lucide-react'
import { Icon } from './ui/Icon'

function promptForLink(editor) {
  const previousUrl = editor.getAttributes('link').href
  const url = window.prompt('URL del link (dejar vacío para quitarlo)', previousUrl || 'https://')
  if (url === null) return // cancelado
  const chain = editor.chain().focus().extendMarkRange('link')
  if (url.trim() === '') {
    chain.unsetLink().run()
  } else {
    chain.setLink({ href: url.trim() }).run()
  }
}

export const COLORS = [
  '#111827', // negro
  '#ef4444', // rojo
  '#f97316', // naranja
  '#eab308', // amarillo
  '#22c55e', // verde
  '#3b82f6', // azul
  '#8b5cf6', // violeta
  '#ec4899', // rosa
  '#6b7280', // gris
]

export const HIGHLIGHT_COLORS = [
  '#fef08a', // amarillo
  '#fecaca', // rojo
  '#fed7aa', // naranja
  '#bbf7d0', // verde
  '#bfdbfe', // azul
  '#e9d5ff', // violeta
  '#fbcfe8', // rosa
  '#e5e7eb', // gris
]

export function ToolBtn({ active, onClick, title, children }) {
  return (
    <button
      type="button"
      onMouseDown={e => { e.preventDefault(); onClick() }}
      title={title}
      className={`px-2 py-1 text-xs rounded font-medium transition-colors select-none ${
        active
          ? 'bg-primary-100 text-primary-700 dark:bg-primary-900/40 dark:text-primary-300'
          : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
      }`}
    >
      {children}
    </button>
  )
}

export function Toolbar({ editor }) {
  if (!editor) return null
  return (
    <div className="flex items-center gap-0.5 px-2 py-1.5 border-b border-gray-200 dark:border-gray-600 flex-wrap bg-gray-50 dark:bg-gray-750 rounded-t-xl">
      <ToolBtn active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()} title="Negrita">
        <strong>B</strong>
      </ToolBtn>
      <ToolBtn active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()} title="Cursiva">
        <em>I</em>
      </ToolBtn>
      <ToolBtn active={editor.isActive('link')} onClick={() => promptForLink(editor)} title="Insertar link (dejar vacío para quitarlo)">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
          <path fillRule="evenodd" d="M12.232 4.232a2.5 2.5 0 013.536 3.536l-1.225 1.224a.75.75 0 001.061 1.06l1.224-1.224a4 4 0 00-5.656-5.656l-3 3a4 4 0 00.225 5.865.75.75 0 00.977-1.138 2.5 2.5 0 01-.142-3.667l3-3z" clipRule="evenodd" />
          <path fillRule="evenodd" d="M11.603 7.963a.75.75 0 00-.977 1.138 2.5 2.5 0 01.142 3.667l-3 3a2.5 2.5 0 01-3.536-3.536l1.225-1.224a.75.75 0 00-1.061-1.06l-1.224 1.224a4 4 0 105.656 5.656l3-3a4 4 0 00-.225-5.865z" clipRule="evenodd" />
        </svg>
      </ToolBtn>

      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-1" />

      <ToolBtn active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} title="Título">
        H2
      </ToolBtn>
      <ToolBtn active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} title="Subtítulo">
        H3
      </ToolBtn>

      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-1" />

      <ToolBtn active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} title="Lista con viñetas">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
          <path fillRule="evenodd" d="M6 4.75A.75.75 0 016.75 4h10.5a.75.75 0 010 1.5H6.75A.75.75 0 016 4.75zM6 10a.75.75 0 01.75-.75h10.5a.75.75 0 010 1.5H6.75A.75.75 0 016 10zm0 5.25a.75.75 0 01.75-.75h10.5a.75.75 0 010 1.5H6.75a.75.75 0 01-.75-.75zM2.5 5.5a1 1 0 100-2 1 1 0 000 2zm0 5.5a1 1 0 100-2 1 1 0 000 2zm0 5a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
        </svg>
      </ToolBtn>
      <ToolBtn active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()} title="Lista numerada">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
          <path fillRule="evenodd" d="M12 4.75A.75.75 0 0112.75 4h4.5a.75.75 0 010 1.5h-4.5A.75.75 0 0112 4.75zm0 5.5A.75.75 0 0112.75 10h4.5a.75.75 0 010 1.5h-4.5A.75.75 0 0112 10.25zm0 5a.75.75 0 01.75-.75h4.5a.75.75 0 010 1.5h-4.5a.75.75 0 01-.75-.75zM2.68 4.51l.77-.27a.75.75 0 011.02.7v3.3a.75.75 0 01-1.5 0V5.64L2.5 5.72a.75.75 0 01-.5-1.41l.68-.24v.43zm-.44 7.22a.75.75 0 01.58-.72c.5-.11.88-.26 1.12-.44.13-.1.2-.2.23-.3a.75.75 0 011.46.25c-.07.43-.3.78-.62 1.04-.24.19-.52.33-.83.44v.41h1a.75.75 0 010 1.5H2.75a.75.75 0 010-1.5h.21a3.06 3.06 0 01-.71-.5.75.75 0 01-.01-1.18zM2.81 15.75a.75.75 0 01.69-.75 2.7 2.7 0 001.15-.35.75.75 0 01.6 1.37 4.2 4.2 0 01-1.71.48.75.75 0 01-.73-.75z" clipRule="evenodd" />
        </svg>
      </ToolBtn>

      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-1" />

      {/* Línea horizontal */}
      <ToolBtn active={false} onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Línea separadora">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
          <path fillRule="evenodd" d="M3 10a.75.75 0 01.75-.75h12.5a.75.75 0 010 1.5H3.75A.75.75 0 013 10z" clipRule="evenodd" />
        </svg>
      </ToolBtn>

      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-1" />

      {/* Colores */}
      <div className="flex items-center gap-1">
        {COLORS.map(color => (
          <button
            key={color}
            type="button"
            title={color}
            onMouseDown={e => { e.preventDefault(); editor.chain().focus().setColor(color).run() }}
            className="w-4 h-4 rounded-full border border-white dark:border-gray-700 shadow-sm hover:scale-125 transition-transform flex-shrink-0"
            style={{ backgroundColor: color }}
          />
        ))}
        <button
          type="button"
          title="Color por defecto"
          onMouseDown={e => { e.preventDefault(); editor.chain().focus().unsetColor().run() }}
          className="w-4 h-4 rounded-full border border-gray-300 dark:border-gray-500 bg-white dark:bg-gray-700 hover:scale-125 transition-transform text-[8px] flex items-center justify-center text-gray-500"
        >
          <Icon as={X} size={16} />
        </button>
      </div>

      <div className="w-px h-4 bg-gray-300 dark:bg-gray-600 mx-1" />

      {/* Resaltador (color de fondo) */}
      <div className="flex items-center gap-1">
        {HIGHLIGHT_COLORS.map(color => (
          <button
            key={color}
            type="button"
            title={`Resaltar en ${color}`}
            onMouseDown={e => { e.preventDefault(); editor.chain().focus().toggleHighlight({ color }).run() }}
            className="w-4 h-4 rounded border border-white dark:border-gray-700 shadow-sm hover:scale-125 transition-transform flex-shrink-0"
            style={{ backgroundColor: color }}
          />
        ))}
        <button
          type="button"
          title="Quitar resaltado"
          onMouseDown={e => { e.preventDefault(); editor.chain().focus().unsetHighlight().run() }}
          className="w-4 h-4 rounded border border-gray-300 dark:border-gray-500 bg-white dark:bg-gray-700 hover:scale-125 transition-transform text-[8px] flex items-center justify-center text-gray-500"
        >
          <Icon as={X} size={16} />
        </button>
      </div>
    </div>
  )
}

export default function RichTextEditor({ defaultContent = '', onChange, onBlur, minHeight = 140, autoFocus = true, resizable = false, editable = true }) {
  const editor = useEditor({
    extensions: [
      // StarterKit v3 ya trae Link: se apaga ahí porque va aparte con su configuración.
      StarterKit.configure({ link: false }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TableKit.configure({ table: { resizable: false } }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } }),
    ],
    content: defaultContent,
    editable,
    onUpdate: ({ editor }) => {
      onChange?.(editor.getHTML())
    },
    onBlur: () => {
      onBlur?.()
    },
  })

  // Reactivo: el mismo editor puede pasar de editable a solo-lectura sin remontarse
  // (ej. `canEdit` cambia al perder permisos, o la pieza cambia de estado).
  useEffect(() => {
    editor?.setEditable(editable)
  }, [editor, editable])

  // Sincronizar si el contenido inicial cambia desde afuera
  useEffect(() => {
    if (!editor) return
    const current = editor.getHTML()
    if (defaultContent !== current) {
      editor.commands.setContent(defaultContent || '', false)
    }
  }, [defaultContent]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (editor && autoFocus) {
      setTimeout(() => editor.commands.focus('end'), 0)
    }
  }, [editor, autoFocus])

  const contentStyle = resizable
    ? { minHeight, maxHeight: 800, height: minHeight, resize: 'vertical', overflow: 'auto' }
    : { minHeight }

  return (
    <div className={`border border-gray-200 dark:border-gray-600 rounded-xl overflow-hidden ${!editable ? 'opacity-60' : ''}`}>
      {editable && <Toolbar editor={editor} />}
      <EditorContent
        editor={editor}
        className="situation-editor p-3 text-sm text-gray-800 dark:text-gray-200 focus:outline-none"
        style={contentStyle}
      />
    </div>
  )
}
