// What the app does inside a page before it is photographed, printed and written down. Every piece is the source of
// a function that runs in the isolated world (render.ts): the page's own scripts neither see it nor can replace what
// it calls. A form's fields can still stand in front of its properties (<input name="childNodes">), so properties of
// elements are read through the getters of their types. All later changes to the page are made on styles, after the
// page's scripts were stopped and its HTML was taken; the kept HTML shows none of them.

/** Shared pieces, set up once as `ao` in the isolated world. */
export const PAGE_TOOLS = String.raw`(() => {
  const getter = (type, key) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, key);
    return node => get.call(node);
  };
  const parentOf = getter(Node, "parentNode");
  const childrenOf = getter(Node, "childNodes");
  const typeOf = getter(Node, "nodeType");
  const nameOf = getter(Element, "localName");
  const shadowOf = getter(Element, "shadowRoot");
  const slotOf = getter(Element, "assignedSlot");
  const hostOf = getter(ShadowRoot, "host");
  const root = Reflect.get(Document.prototype, "documentElement", document);
  const body = Reflect.get(Document.prototype, "body", document);
  const rectOf = el => Element.prototype.getBoundingClientRect.call(el);
  /** The nodes that stand inside an element as shown: a component's own content, and what is put into its slots. */
  const kids = el => {
    const shadow = shadowOf(el);
    if (shadow) return childrenOf(shadow);
    const given = nameOf(el) === "slot" && el.assignedNodes ? el.assignedNodes() : [];
    return given.length ? given : childrenOf(el);
  };
  /** The element around another, as shown. */
  const up = el => {
    const parent = slotOf(el) ?? parentOf(el);
    if (!parent) return null;
    return typeOf(parent) === 1 ? parent : typeOf(parent) === 11 && shadowOf(hostOf(parent)) ? hostOf(parent) : null;
  };
  /** An element and all within it as shown, each before what it holds. */
  const flat = top => {
    const out = [];
    const stack = top ? [top] : [];
    while (stack.length) {
      const el = stack.pop();
      out.push(el);
      const inside = kids(el);
      for (let i = inside.length - 1; i >= 0; i--) if (typeOf(inside[i]) === 1) stack.push(inside[i]);
    }
    return out;
  };
  /** Style values that win over the page's own rules, its animations and its transitions. */
  const put = (el, values) => {
    const type = [HTMLElement, SVGElement, MathMLElement].find(type => el instanceof type);
    if (!type) return;
    const style = Reflect.get(type.prototype, "style", el);
    for (const [name, value] of Object.entries({ transition: "none", ...values })) style.setProperty(name, value, "important");
  };
  const inWindow = ({ left, right, top, bottom }) =>
    right > left && bottom > top && right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
  /** Whether an element, or one around it, holds fixed elements to itself instead of to the window. */
  const holdsFixed = el => {
    for (let at = el; at; at = up(at)) {
      const style = getComputedStyle(at);
      if ([style.transform, style.translate, style.rotate, style.scale, style.perspective].some(value => value !== "none") ||
          at !== root && [style.filter, style.backdropFilter].some(value => value !== "none") ||
          /transform|translate|rotate|scale|perspective|filter/.test(style.willChange) ||
          /layout|paint|strict|content/.test(style.contain) || style.contentVisibility !== "visible") return true;
    }
    return false;
  };
  const fixedToWindow = el => getComputedStyle(el).position === "fixed" &&
    (el.matches(":modal, :popover-open") || !holdsFixed(up(el)));
  globalThis.ao = { getter, parentOf, childrenOf, typeOf, nameOf, shadowOf, slotOf, root, body, rectOf, kids, up, flat, put, inWindow, holdsFixed, fixedToWindow };
})()`;

/**
 * For the print only: a browser prints what is fixed to the window on every page, over the text (FR-1078). Each such
 * element gets the place it has in the picture, once: `absolute`, measured from the top of the page, with the height
 * the window gave it. What stands outside the window is left out; in the page's flow it would widen the print.
 */
export const PLACE_FIXED_ONCE = String.raw`(() => {
  const { root, body, rectOf, up, flat, put, inWindow, holdsFixed, fixedToWindow } = ao;
  const SHEET = 1122; // the height of an A4 page
  // An element placed absolutely starts from the nearest one around it that has a position of its own. Where that one
  // does not begin at the top of the page, or cuts the element off, the element is moved to the end of the document.
  const placed = new Set();
  const reachesTop = (el, rect) => {
    let base;
    for (let at = up(el); at; at = up(at)) {
      if (placed.has(at)) return true;
      const style = getComputedStyle(at);
      if (!base && style.position === "static") continue;
      const own = rectOf(at);
      if (!base) {
        base = at;
        if (own.top > 200 || own.left > 1 || own.right < innerWidth - 1) return false;
      }
      if (at !== root && at !== body && style.overflowY !== "visible" && (own.top > rect.top || own.bottom < rect.bottom)) return false;
    }
    return true;
  };
  // The look of a moved element: whatever the rules of its old place gave it, except sizes and places.
  const looks = el => { const style = getComputedStyle(el); return Array.from(style, name => [name, style.getPropertyValue(name)]); };
  const SIZES = /^(?:width|height|(?:inline|block)-size|top|right|bottom|left|inset.*|perspective-origin|transform-origin|transition.*)$/;
  const move = el => {
    const all = flat(el);
    if (all.length > 400) return;
    const before = all.map(looks);
    if (root.moveBefore) root.moveBefore(el, null); else root.append(el);
    all.forEach((each, i) => {
      const now = getComputedStyle(each);
      put(each, Object.fromEntries(before[i].filter(([name, value]) => !SIZES.test(name) && now.getPropertyValue(name) !== value)));
    });
  };

  const everything = flat(root);
  const rules = new Map();
  const drawn = [];
  for (const el of everything) {
    for (const part of ["::before", "::after"]) {
      const style = getComputedStyle(el, part);
      if (style.position !== "fixed" || style.content === "none" || style.content === "normal" || holdsFixed(el)) continue;
      const top = parseFloat(style.top) || 0;
      const height = parseFloat(style.height) || 0;
      let base = el;
      while (base && getComputedStyle(base).position === "static") base = up(base);
      drawn.push([el, part, top >= innerHeight || top + height <= 0 ? "display:none!important"
        : "position:absolute!important;transition:none!important;bottom:auto!important;height:" + style.height +
          "!important;top:" + (top - (base ? rectOf(base).top : 0)) + "px!important"]);
    }
    if (el.matches(":modal")) drawn.push([el, "::backdrop",
      "position:absolute!important;inset:0 0 auto 0!important;height:" + innerHeight + "px!important"]);
  }
  drawn.forEach(([el, part, values], i) => {
    el.setAttribute("ao-drawn-" + i, "");
    const home = el.getRootNode();
    // The names of ids weigh more than any class of the page.
    rules.set(home, (rules.get(home) ?? "") + ":is([ao-drawn-" + i + "],#ao#ao#ao)" + part + "{" + values + "}");
  });
  for (const [home, text] of rules) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    home.adoptedStyleSheets = [...home.adoptedStyleSheets, sheet];
  }

  const fixed = everything.filter(el => el !== root && fixedToWindow(el)).map(el => {
    const rect = rectOf(el);
    const style = getComputedStyle(el);
    const given = el.computedStyleMap();
    const auto = name => String(given.get(name)) === "auto";
    const byName = given.get("height") instanceof CSSKeywordValue; // auto, fit-content …
    const values = { position: "absolute", top: parseFloat(style.top) ? style.top : "0px", bottom: "auto" };
    if (!byName || auto("height") && !auto("top") && !auto("bottom")) values.height = style.height;
    // On the narrower sheet a distance from the left would push a right-hand element over the edge.
    if (auto("right") && !auto("left") && !String(given.get("left")).includes("%") && rect.left + rect.right > innerWidth) {
      Object.assign(values, { left: "auto", right: style.right });
    }
    if (rect.width > 790) values["max-width"] = "100%";
    // None of it reaches the second page, also when it grows on the narrower sheet. What ran out of the window ends
    // where the window ended. The margin leaves shadows and what stands out over an edge.
    const end = rect.bottom > innerHeight + 1 ? innerHeight : SHEET - 40;
    if (rect.top + 2 * rect.height > end) {
      Object.assign(values, { "max-height": end - rect.top + "px", "box-sizing": "border-box" });
      if (values.height) values.height = (el.offsetHeight ?? rect.height) + "px";
      if (style.overflowY === "visible") Object.assign(values, { overflow: "clip", "overflow-clip-margin": "40px" });
    }
    return { el, rect, values, shown: inWindow(rect) || flat(el).some(each => inWindow(rectOf(each))) };
  });
  for (const { el, rect, values, shown } of fixed) {
    if (!shown) { put(el, { display: "none" }); continue; }
    if (!el.matches(":modal, :popover-open") && !reachesTop(el, rect)) move(el);
    put(el, values);
    placed.add(el);
    const off = rect.top - rectOf(el).top;
    if (Math.abs(off) > 0.5) put(el, { top: parseFloat(values.top) + off + "px" });
  }
})()`;

/**
 * The one box that scrolls most of the page's text while the window stands still (FR-1079), or null. Small scrolling
 * boxes (code, a chat, a list) are none. `overflow: hidden` counts for the body only: there a dialog holds the page
 * still; elsewhere it hides what a reader does not see either.
 */
export const FIND_BOX = String.raw`(() => {
  const { typeOf, childrenOf, nameOf, root, body, rectOf, up, flat } = ao;
  const all = flat(root);
  const held = body && getComputedStyle(body);
  // The body's own overflow is the window's, unless the document element has one too.
  const bodyScrolls = held && getComputedStyle(root).overflowY !== "visible" && held.overflowY !== "visible" && held.overflowY !== "clip";
  const boxes = all.filter(el => {
    if (el === root) return false;
    if (el === body && held.position === "fixed") return Math.max(rectOf(el).height, el.scrollHeight) > innerHeight + 1;
    if (el.scrollHeight <= el.clientHeight + 1) return false;
    if (el === body) return bodyScrolls;
    return el.clientHeight >= innerHeight / 2 && el.clientWidth >= innerWidth / 4 && /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY);
  });
  ao.box = null;
  if (!boxes.length) return false;
  const amount = new Map(all.map(el => {
    let own = 0;
    if (!/^(?:script|style|noscript|template|title)$/.test(nameOf(el))) {
      for (const node of childrenOf(el)) if (typeOf(node) === 3) own += node.data.replace(/\s+/g, "").length;
    }
    return [el, own && el.checkVisibility({ visibilityProperty: true }) ? own : 0];
  }));
  for (let i = all.length - 1; i > 0; i--) {
    const outer = up(all[i]);
    if (outer) amount.set(outer, (amount.get(outer) ?? 0) + amount.get(all[i]));
  }
  // At most one box, or several inside each other, can hold more than half. The innermost of them scrolls the text.
  ao.box = boxes.filter(el => amount.get(el) > amount.get(root) / 2).at(-1) ?? null;
  return !!ao.box;
})()`;

/** Lets that box, and all around it, grow to the height of the text. Everything else keeps its size. */
export const LIFT_BOX = String.raw`(() => {
  const { box, root, body, up, flat, put } = ao;
  if (!box) return;
  const around = [];
  for (let at = box; at; at = up(at)) around.push(at);
  const small = flat(root).filter(el => !around.includes(el) && el.clientHeight && el.scrollHeight > el.clientHeight + 1 &&
    /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY)).map(el => [el, getComputedStyle(el).height]);
  const changes = around.map(el => {
    const style = getComputedStyle(el);
    const outer = up(el);
    const row = outer && getComputedStyle(outer);
    const values = { height: "auto", "max-height": "none" };
    if (style.contain !== "none") values.contain = "none";
    if (style.containerType === "size") values["container-type"] = "inline-size";
    if (el === root || el === body) {
      if (style.position === "fixed") Object.assign(values, { position: "static" });
    } else if (style.position === "fixed" || style.position === "absolute") {
      Object.assign(values, { position: "absolute", top: style.top, bottom: "auto" });
    }
    // Wide things stay cut at the box's sides, as they were.
    if (el !== root && style.overflowY !== "visible") Object.assign(values, { "overflow-x": "clip", "overflow-y": "visible" });
    if (row && /flex$/.test(row.display) && row.flexDirection.startsWith("column")) values.flex = "0 0 auto";
    if (/grid$/.test(style.display)) values["grid-template-rows"] = style.gridTemplateRows.replace(/[\d.]+px/g, "minmax($&, auto)");
    return [el, values];
  });
  box.scrollTop = 0;
  for (const [el, height] of small) put(el, { height, "min-height": height, "max-height": height });
  for (const [el, values] of changes) put(el, values);
})()`;
