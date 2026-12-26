/**
 * The page's elements as a reader sees them: with what stands inside open components (shadow roots), and with what is put
 * into a component's slots in its place. Properties are read through the getters of their types, because a form's field
 * can stand in front of its own (<input name="childNodes">). Runs in the page (content script), never in the background.
 */
export const childrenOf = (node: Node): ArrayLike<Node> => Reflect.get(Node.prototype, "childNodes", node) as ArrayLike<Node>;
export const typeOf = (node: Node): number => Reflect.get(Node.prototype, "nodeType", node) as number;
export const nameOf = (el: Element): string => Reflect.get(Element.prototype, "localName", el) as string;
/** The root of an open component; a closed one stays unknown. */
export const shadowOf = (el: Element): ShadowRoot | null => Reflect.get(Element.prototype, "shadowRoot", el) as ShadowRoot | null;
export const slotOf = (node: Node): HTMLSlotElement | null => (node as Element | Text).assignedSlot ?? null;

/** The nodes that stand inside an element as shown. */
function inside(el: Element): ArrayLike<Node> {
  const shadow = shadowOf(el);
  if (shadow) return childrenOf(shadow);
  const given = nameOf(el) === "slot" && (el as HTMLSlotElement).assignedNodes ? (el as HTMLSlotElement).assignedNodes() : [];
  return given.length ? given : childrenOf(el);
}

/** The element around another, as shown. */
export function around(el: Element): Element | null {
  const parent = slotOf(el) ?? (Reflect.get(Node.prototype, "parentNode", el) as Node | null);
  if (!parent) return null;
  if (typeOf(parent) === 1) return parent as Element;
  return typeOf(parent) === 11 ? ((parent as Partial<ShadowRoot>).host ?? null) : null;
}

/** An element and all within it as shown, each before what it holds. */
export function shownElements(top: Element): Element[] {
  const out: Element[] = [];
  const stack = [top];
  for (let el = stack.pop(); el; el = stack.pop()) {
    out.push(el);
    const nodes = inside(el);
    for (let i = nodes.length - 1; i >= 0; i--) if (typeOf(nodes[i]!) === 1) stack.push(nodes[i] as Element);
  }
  return out;
}
