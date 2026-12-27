// happy-dom define en Node.prototype getters de `nodeName`, `nodeType` y `ownerDocument`
// que no hacen lo que dice el estándar: el de `nodeName` devuelve '' para cualquier nodo
// (el valor real lo pone Element/Text/... en su propio prototipo). En un navegador, el
// getter de Node.prototype resuelve según el tipo de nodo.
//
// DOMPurify 3.5 lee esas propiedades con el getter de Node.prototype (para que un
// formulario con <input name="nodeName"> no lo engañe). Con happy-dom tal cual, no
// reconoce ningún elemento y deja pasar atributos como `onerror`: los tests de saneado
// fallaban aunque en Chrome sanea bien (auditoría 9.5). Este shim hace que el getter de
// Node.prototype delegue en el del prototipo más específico, como en un navegador.
export function installHappyDomShims(NodeCtor = globalThis.Node) {
  if (!NodeCtor?.prototype || NodeCtor.prototype.__happyDomShimmed) return
  for (const prop of ['nodeName', 'nodeType', 'ownerDocument']) {
    const base = Object.getOwnPropertyDescriptor(NodeCtor.prototype, prop)
    if (!base?.get) continue
    Object.defineProperty(NodeCtor.prototype, prop, {
      configurable: true,
      enumerable: base.enumerable,
      get() {
        let proto = Object.getPrototypeOf(this)
        while (proto && proto !== NodeCtor.prototype) {
          const own = Object.getOwnPropertyDescriptor(proto, prop)
          if (own?.get) return own.get.call(this)
          proto = Object.getPrototypeOf(proto)
        }
        return base.get.call(this)
      },
    })
  }
  Object.defineProperty(NodeCtor.prototype, '__happyDomShimmed', { value: true })
}

installHappyDomShims()
