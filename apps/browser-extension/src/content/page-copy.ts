/**
 * A copy of the page in which the text of open components (shadow roots) and of frames of the same origin stands as
 * ordinary elements, where a reader sees it (FR-1079): `outerHTML` and `importNode` leave both out. The copy lives in an
 * inert document (no browsing context), where nothing runs and nothing is fetched. What comes from a component or a frame
 * brings no script, style sheet, template, title or meta tag of its own. The caller cleans the whole copy (snapshotHtml).
 */
import { childrenOf, nameOf, shadowOf, slotOf, typeOf } from "./page-elements.js";

const XHTML = "http://www.w3.org/1999/xhtml";

/** Where a node stands: within a component or a frame (`inner`), within a frame, and what is around the component. */
interface Where {
  inner?: true;
  frame?: true;
  outer?: Where;
}

/** The document of a frame that is of the page's own origin and that a reader sees. */
function seenIn(el: Element): Document | undefined {
  if (el.namespaceURI !== XHTML || !/^i?frame$/.test(nameOf(el))) return undefined;
  const { width, height } = el.getBoundingClientRect();
  if (width <= 1 || height <= 1 || !el.checkVisibility({ visibilityProperty: true })) return undefined;
  try {
    const inner = (el as HTMLIFrameElement).contentDocument; // null for another origin
    return inner?.body ? inner : undefined;
  } catch {
    return undefined;
  }
}

const isBlank = (node: Node): boolean => typeOf(node) !== 1 && !(typeOf(node) === 3 && node.nodeValue?.trim());

export function copyWithParts(doc: Document): HTMLElement {
  const inert = doc.implementation.createHTMLDocument("");
  let copy: Node | undefined;
  /** What a component holds but does not show, with the copy of the component: put at its end. */
  const unshown: Array<[Element, Element]> = [];
  const stack: Array<[node: Node, to: Node | undefined, where: Where]> = [[doc.documentElement, undefined, {}]];
  const add = (nodes: ArrayLike<Node>, to: Node, where: Where): void => {
    for (let i = nodes.length - 1; i >= 0; i--) stack.push([nodes[i]!, to, where]);
  };
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [node, to, where] = top;
    const put = <T extends Node>(made: T): T => {
      if (to) to.appendChild(made);
      else copy = made;
      return made;
    };
    if (typeOf(node) !== 1) {
      put(inert.importNode(node, false));
      continue;
    }
    const el = node as Element;
    const name = nameOf(el);
    const html = el.namespaceURI === XHTML;
    if (where.inner && (name === "script" || name === "style" || (html && /^(?:noscript|link|meta|base|title|template)$/.test(name)))) continue;
    if (html && name === "template") {
      put(inert.importNode(el, true));
      continue;
    }
    const framed = seenIn(el);
    if (framed) {
      add(childrenOf(framed.body), put(inert.createElement("div")), { inner: true, frame: true });
      continue;
    }
    if (html && name === "slot" && where.outer) {
      const given = (el as HTMLSlotElement).assignedNodes();
      if (given.length) add(given, to!, where.outer);
      else add(childrenOf(el), to!, where);
      continue;
    }
    if (html && name === "frameset") {
      // An old page of frames has no body; beside a body, the frames' text would be lost again.
      add(childrenOf(el), put(inert.createElement(el.parentNode === doc.documentElement ? "body" : "div")), where);
      continue;
    }
    const made = put(inert.importNode(el, false));
    // Its style sheet stays behind: what it hides stays hidden.
    if (where.inner && getComputedStyle(el).display === "none") made.setAttribute("hidden", "");
    if (where.frame) {
      // A frame's own addresses are read against the frame's.
      for (const key of ["href", "src"]) {
        const address = made.getAttribute(key);
        if (address && URL.canParse(address, el.baseURI)) made.setAttribute(key, new URL(address, el.baseURI).href);
      }
    }
    const shadow = shadowOf(el);
    if (!shadow) {
      add(childrenOf(el), made, where);
      continue;
    }
    // What the component has no slot for is not shown. It was always in the kept HTML, and stays there, hidden.
    const left = Array.from(childrenOf(el)).filter((child) => (typeOf(child) === 1 || typeOf(child) === 3) && !slotOf(child));
    if (left.some((child) => !isBlank(child))) {
      const aside = inert.createElement("div");
      aside.setAttribute("hidden", "");
      add(left, aside, where);
      unshown.push([made, aside]);
    }
    // Without its style sheet a component is a run of text. One that stood as a block still does.
    const block = !/^(?:inline|contents|none)/.test(getComputedStyle(el).display);
    add(childrenOf(shadow), block ? made.appendChild(inert.createElement("div")) : made, { ...where, inner: true, outer: where });
  }
  for (const [host, aside] of unshown) host.appendChild(aside);
  return copy as HTMLElement;
}
