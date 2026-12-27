// What the app does inside a page before it is photographed, printed and written down. Every piece is the source of
// a function that runs in the isolated world (render.ts): the page's own scripts neither see it nor can replace what
// it calls. A form's fields can still stand in front of its properties (<input name="childNodes">), so properties of
// elements are read through the getters of their types, and methods are taken from there too. All later changes to the page are made on styles, after the
// page's scripts were stopped and its HTML was taken; the kept HTML shows none of them.

/** Shared pieces, set up once as `ao` in the isolated world. */
export const PAGE_TOOLS = String.raw`(() => {
  const getter = (type, key) => {
    const { get } = Object.getOwnPropertyDescriptor(type.prototype, key);
    return node => get.call(node);
  };
  const method = (type, key) => {
    const run = type.prototype[key];
    return (node, ...given) => run.apply(node, given);
  };
  const parentOf = getter(Node, "parentNode");
  const childrenOf = getter(Node, "childNodes");
  const typeOf = getter(Node, "nodeType");
  const nameOf = getter(Element, "localName");
  const shadowOf = getter(Element, "shadowRoot");
  const slotOf = getter(Element, "assignedSlot");
  const hostOf = getter(ShadowRoot, "host");
  const rectOf = method(Element, "getBoundingClientRect");
  const matches = method(Element, "matches");
  const isVisible = method(Element, "checkVisibility");
  const fullHeight = getter(Element, "scrollHeight");
  const innerHeightOf = getter(Element, "clientHeight");
  const attributeOf = method(Element, "getAttribute");
  const mark = method(Element, "setAttribute");
  const homeOf = method(Node, "getRootNode");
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
  const styleOf = el => {
    const type = [HTMLElement, SVGElement, MathMLElement].find(type => el instanceof type);
    return type ? Reflect.get(type.prototype, "style", el) : null;
  };
  /** Style values that win over the page's own rules, its animations and its transitions. */
  const put = (el, values) => {
    const style = styleOf(el);
    if (!style) return;
    for (const [name, value] of Object.entries({ transition: "none", ...values })) style.setProperty(name, value, "important");
  };
  const inWindow = ({ left, right, top, bottom }) =>
    right > left && bottom > top && right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
  /** Whether an element, or one around it, holds fixed elements to itself instead of to the window; and which one. */
  const fixedHolder = el => {
    for (let at = el; at; at = up(at)) {
      const style = getComputedStyle(at);
      if ([style.transform, style.translate, style.rotate, style.scale, style.perspective].some(value => value !== "none") ||
          at !== ao.root && [style.filter, style.backdropFilter].some(value => value !== "none") ||
          /transform|translate|rotate|scale|perspective|filter/.test(style.willChange) ||
          /layout|paint|strict|content/.test(style.contain) || style.contentVisibility !== "visible") return at;
    }
    return null;
  };
  const holdsFixed = el => !!fixedHolder(el);
  const fixedToWindow = el => getComputedStyle(el).position === "fixed" &&
    (matches(el, ":modal, :popover-open") || !holdsFixed(up(el)));
  /** The page's own text in an element itself, not in what it holds. */
  const ownText = el => {
    let length = 0;
    if (!/^(?:script|style|noscript|template|title)$/.test(nameOf(el))) {
      for (const node of childrenOf(el)) if (typeOf(node) === 3) length += node.data.replace(/\s+/g, "").length;
    }
    return length;
  };
  /** Style values for what an element draws before or after itself: [element, "::before", "name:value!important;…"]. */
  let marks = 0;
  const draw = drawn => {
    const rules = new Map();
    for (const [el, part, values] of drawn) {
      const name = "aodrawn-" + marks++;
      mark(el, name, "");
      const home = homeOf(el);
      // The names of ids weigh more than any class of the page.
      rules.set(home, (rules.get(home) ?? "") + ":is([" + name + "],#ao#ao#ao)" + part + "{" + values + "}");
    }
    for (const [home, text] of rules) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      const type = home instanceof Document ? Document : ShadowRoot;
      Reflect.set(type.prototype, "adoptedStyleSheets", [...Reflect.get(type.prototype, "adoptedStyleSheets", home), sheet], home);
    }
  };
  globalThis.ao = {
    getter, method, parentOf, childrenOf, typeOf, nameOf, shadowOf, slotOf, rectOf, matches, isVisible, fullHeight, innerHeightOf, attributeOf, mark, homeOf,
    kids, up, flat, styleOf, put, inWindow, fixedHolder, holdsFixed, fixedToWindow, ownText, draw,
    // A page can put another document element in place at any time.
    get root() { return Reflect.get(Document.prototype, "documentElement", document); },
    get body() { return Reflect.get(Document.prototype, "body", document); },
  };
})()`;

/**
 * For the print only: a browser prints what is fixed to the window on every page, over the text (FR-1078). Each such
 * element gets the place it has in the picture, once: `absolute`, measured from the top of the page, with the height
 * the window gave it. What stands outside the window is left out; in the page's flow it would widen the print.
 * A layer behind the text hides none of it, and light text cannot be read without it: that one stays on every page.
 */
export const PLACE_FIXED_ONCE = String.raw`(() => {
  const { method, getter, root, body, rectOf, up, flat, put, inWindow, holdsFixed, fixedToWindow, matches, ownText, homeOf } = ao;
  const hostOf = getter(ShadowRoot, "host");
  const stylesOf = method(Element, "computedStyleMap");
  const offsetHeightOf = getter(HTMLElement, "offsetHeight");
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
  const all = new Set(everything.filter(el => el !== root && fixedToWindow(el)));
  const isWide = (width, height) => Math.min(width, innerWidth) * Math.min(height, innerHeight) >= innerWidth * innerHeight / 2;
  const layers = new Set([...all].filter(el => { const { width, height } = rectOf(el); return isWide(width, height) && !ao.words(el); }));
  for (const el of layers) put(el, { "pointer-events": "auto" }); // or the browser does not say where they stand
  const inFixed = el => { for (let at = el; at; at = up(at)) if (all.has(at)) return true; return false; };
  // Points at the lines of the page's text in the first window, and all that stands there, from the top down. Each is
  // asked of the text's own document or component: from outside, a component shows as one element.
  let points;
  const findPoints = () => {
    const found = [];
    for (const el of everything) {
      if (!ownText(el) || inFixed(el) || !ao.isVisible(el, { visibilityProperty: true })) continue;
      for (const node of ao.childrenOf(el)) {
        if (ao.typeOf(node) !== 3 || !node.data.trim()) continue;
        const range = new Range();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) if (inWindow(line)) found.push([el, line]);
      }
    }
    const step = Math.max(1, found.length / 300);
    return Array.from({ length: Math.min(300, found.length) }, (_, i) => {
      const [text, { left, right, top, bottom }] = found[Math.floor(i * step)];
      const home = homeOf(text);
      const homes = [home];
      while (homes.at(-1) instanceof ShadowRoot) homes.push(homeOf(hostOf(homes.at(-1))));
      const type = home instanceof ShadowRoot ? ShadowRoot : Document;
      const stack = method(type, "elementsFromPoint")(home,
        (Math.max(left, 0) + Math.min(right, innerWidth)) / 2, (Math.max(top, 0) + Math.min(bottom, innerHeight)) / 2);
      return { text, homes, stack };
    }).filter(({ text, stack }) => stack.includes(text)); // not words that nobody sees, such as those for screen readers
  };
  // A first window without words tells nothing: then the place of the first words below it is asked. What is fixed to the
  // window stands there too.
  const askBelow = () => {
    const el = everything.find(each => ownText(each) && !inFixed(each) && ao.isVisible(each, { visibilityProperty: true }) && rectOf(each).top >= innerHeight);
    if (!el) return [];
    const { scrollX: left, scrollY: top } = window;
    window.scrollTo({ left, top: top + rectOf(el).top - innerHeight / 2, behavior: "instant" });
    const found = findPoints();
    window.scrollTo({ left, top, behavior: "instant" });
    return found;
  };
  // Whether the page's text stands over a layer, or over what an element draws, at most of the places where both meet.
  const isBehind = (el, zIndex) => {
    if (!points && !(points = findPoints()).length) points = askBelow();
    let over = 0;
    let under = 0;
    for (const { text, homes, stack } of points) {
      let at = el;
      while (!homes.includes(homeOf(at)) && homeOf(at) instanceof ShadowRoot) at = hostOf(homeOf(at));
      const place = stack.indexOf(at);
      const line = stack.indexOf(text);
      if (text === el || place < 0 || line < 0) continue;
      if (place < line) over++; else under++;
    }
    return over + under ? under > over : zIndex < 0 && !inFixed(up(el));
  };
  const behind = new Set([...layers].filter(el => isBehind(el, getComputedStyle(el).zIndex)));

  const drawn = [];
  for (const el of everything) {
    for (const part of ["::before", "::after"]) {
      const style = getComputedStyle(el, part);
      if (style.position !== "fixed" || style.content === "none" || style.content === "normal" || holdsFixed(el)) continue;
      const top = parseFloat(style.top) || 0;
      const height = parseFloat(style.height) || 0;
      if (/^(?:"\s*"|url\()/.test(style.content) && isWide(parseFloat(style.width), height) && isBehind(el, style.zIndex)) continue;
      let base = el;
      while (base && getComputedStyle(base).position === "static") base = up(base);
      drawn.push([el, part, top >= innerHeight || top + height <= 0 ? "display:none!important"
        : "position:absolute!important;transition:none!important;bottom:auto!important;height:" + style.height +
          "!important;top:" + (top - (base ? rectOf(base).top : 0)) + "px!important"]);
    }
    if (matches(el, ":modal")) drawn.push([el, "::backdrop",
      "position:absolute!important;inset:0 0 auto 0!important;height:" + innerHeight + "px!important"]);
  }
  ao.draw(drawn);

  const fixed = [...all].filter(el => !behind.has(el)).map(el => {
    const rect = rectOf(el);
    const style = getComputedStyle(el);
    const given = stylesOf(el);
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
      if (values.height) values.height = (el instanceof HTMLElement ? offsetHeightOf(el) : rect.height) + "px";
      if (style.overflowY === "visible") Object.assign(values, { overflow: "clip", "overflow-clip-margin": "40px" });
    }
    return { el, rect, values, shown: inWindow(rect) || flat(el).some(each => inWindow(rectOf(each))) };
  });
  for (const { el, rect, values, shown } of fixed) {
    if (!shown) { put(el, { display: "none" }); continue; }
    if (!matches(el, ":modal, :popover-open") && !reachesTop(el, rect)) move(el);
    put(el, values);
    placed.add(el);
    const off = rect.top - rectOf(el).top;
    if (Math.abs(off) > 0.5) put(el, { top: parseFloat(values.top) + off + "px" });
  }
})()`;

/**
 * The sheet is narrower than the window, and a site may fix something only there, for small screens. The picture shows
 * no such thing: in the print each stands as the picture has it, or not at all. A menu that a narrow screen keeps
 * closed, beside the sheet or unseen, stays closed. FIND_FIXED_ON_SHEET runs while the window is as wide as the sheet,
 * UNFIX_ON_SHEET when it has its own width again.
 */
export const FIND_FIXED_ON_SHEET = String.raw`(() => {
  const { root, flat, fixedToWindow, holdsFixed, put, draw, inWindow, rectOf, isVisible } = ao;
  ao.placeAgain?.();
  ao.stretch?.(1.04); // the text is longer on the sheet, and leaves some room at the foot of each page
  const parts = [];
  for (const el of flat(root)) {
    if (el !== root && fixedToWindow(el)) parts.push({ el });
    for (const part of ["::before", "::after"]) {
      const { position, content } = getComputedStyle(el, part);
      if (position === "fixed" && content !== "none" && content !== "normal" && !holdsFixed(el)) parts.push({ el, part });
    }
  }
  // The time stands still: what moves to its place on the sheet slowly would never arrive.
  for (const { el, part } of parts) if (!part) for (const each of flat(el)) put(each, {});
  draw(parts.filter(({ part }) => part).map(({ el, part }) => [el, part, "transition:none!important"]));
  for (const each of parts) {
    const { el, part } = each;
    if (!part) {
      each.open = flat(el).some(inner => inWindow(rectOf(inner)) && isVisible(inner, { visibilityProperty: true, opacityProperty: true }));
      continue;
    }
    const style = getComputedStyle(el, part);
    const [left, width, top, height] = [style.left, style.width, style.top, style.height].map(value => parseFloat(value) || 0);
    each.open = +style.opacity > 0 && style.visibility === "visible" &&
      left < innerWidth && !(left < 0 && left + width <= 0) && top < innerHeight && !(top < 0 && top + height <= 0);
  }
  ao.onSheet = parts;
  return parts.length > 0;
})()`;
export const UNFIX_ON_SHEET = String.raw`(() => {
  const { method, put, draw, fixedToWindow, holdsFixed, isVisible, rectOf } = ao;
  const SHEET_WIDTH = 794;
  const stylesOf = method(Element, "computedStyleMap");
  const PLACE = ["top", "right", "bottom", "left"];
  const SIZE = ["width", "min-width", "max-width", "height", "min-height", "max-height"];
  const drawn = [];
  for (const { el, part, open } of ao.onSheet) {
    const style = getComputedStyle(el, part);
    // Fixed here as well: a layer behind the text, which stays.
    if (style.position === "fixed" && (part ? !holdsFixed(el) : fixedToWindow(el))) continue;
    const shown = open && isVisible(el) && (!part || !/^(?:none|normal)$/.test(style.content) && style.display !== "none");
    const values = !shown ? { display: "none" } : {
      position: style.position === "fixed" ? "absolute" : style.position,
      ...Object.fromEntries(PLACE.map(name => [name, style.position === "static" ? "auto" : style[name]])),
    };
    // A narrow screen gives it another size as well, often the height of the window.
    if (shown && !part) {
      const given = stylesOf(el);
      if (style.position !== "static") for (const name of PLACE) values[name] = String(given.get(name));
      for (const name of SIZE) values[name] = String(given.get(name));
      if (values["max-width"] === "none") values["max-width"] = "100%";
      for (const name of ["transform", "translate", "rotate", "scale"]) values[name] = style[name];
      // On the narrower sheet a distance from the left would push it over the edge: it keeps the one from the right.
      const { left, right } = rectOf(el);
      const fits = values.width === "auto" && values.right !== "auto" && parseFloat(style.left) + parseFloat(style.right) <= SHEET_WIDTH * 0.6;
      if (style.position === "absolute" && right > SHEET_WIDTH && left + right > innerWidth && !/auto|%/.test(values.left) && !fits) {
        Object.assign(values, { left: "auto", right: style.right }, values.width === "auto"
          ? { width: Math.min(parseFloat(style.width), SHEET_WIDTH - parseFloat(style.right) - (right - left - parseFloat(style.width))) + "px" } : {});
      }
    }
    if (part) drawn.push([el, part, Object.entries(values).map(([name, value]) => name + ":" + value + "!important").join(";")]);
    else put(el, values);
  }
  draw(drawn);
})()`;

/**
 * The one box that scrolls most of the page's text while the window stands still (FR-1079), or null. Small scrolling
 * boxes (code, a chat, a list) are none. `overflow: hidden` counts for the body only: there a dialog holds the page
 * still; elsewhere it hides what a reader does not see either.
 */
export const FIND_BOX = String.raw`(() => {
  const { getter, root, body, rectOf, up, flat, matches, isVisible, fullHeight, innerHeightOf, fixedToWindow, ownText } = ao;
  const innerWidthOf = getter(Element, "clientWidth");
  const all = flat(root);
  const held = body && getComputedStyle(body);
  // The body's own overflow is the window's, unless the document element has one too.
  const bodyScrolls = held && getComputedStyle(root).overflowY !== "visible" && held.overflowY !== "visible" && held.overflowY !== "clip";
  let boxes = all.filter(el => {
    if (el === root) return false;
    if (el === body && held.position === "fixed") return Math.max(rectOf(el).height, fullHeight(el)) > innerHeight + 1;
    if (fullHeight(el) <= innerHeightOf(el) + 1) return false;
    if (el === body) return bodyScrolls;
    // Code in a page scrolls in a box, long or short. Only one that all but fills the window is the page itself.
    const least = matches(el, "pre, code, :has(> pre:only-child)") ? 0.75 : 0.5;
    return innerHeightOf(el) >= innerHeight * least && innerWidthOf(el) >= innerWidth / 4 && /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY);
  });
  ao.box = null;
  if (!boxes.length) return false;
  const amount = new Map(all.map(el => {
    const own = ownText(el);
    return [el, own && isVisible(el, { visibilityProperty: true }) ? own : 0];
  }));
  // A dialog or a list fixed over a page that scrolls by itself is not the page, however long the text in it.
  const over = new Set();
  let outside = 0;
  let app = false;
  const isDialog = el => matches(el, "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]");
  // One that lets nothing through and all but fills the window is the page, when hardly more lies under it than it hides.
  const hidesPage = el => {
    const { left, right, top, bottom } = rectOf(el);
    return (Math.min(right, innerWidth) - Math.max(left, 0)) * (Math.min(bottom, innerHeight) - Math.max(top, 0)) >= 0.75 * innerWidth * innerHeight &&
      !/^(?:transparent|rgba)|\//.test(getComputedStyle(el).backgroundColor);
  };
  for (const el of all) {
    if (over.has(up(el))) over.add(el);
    else if (el !== root && el !== body && (isDialog(el) || fixedToWindow(el))) {
      over.add(el);
      app ||= !isDialog(el) && flat(el).some(each => !isDialog(each) && hidesPage(each));
    } else outside += amount.get(el);
  }
  if (outside >= 200 && (fullHeight(root) > innerHeight * (app ? 1.25 : 1) + 1 || boxes.some(el => !over.has(el)))) {
    boxes = boxes.filter(el => !over.has(el));
    for (const el of over) amount.set(el, 0);
  }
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
  const { box, root, body, up, flat, styleOf, put, rectOf, fullHeight, innerHeightOf, getter, method, isVisible, kids, typeOf } = ao;
  const [innerWidthOf, fullWidth, zoomOf] = ["clientWidth", "scrollWidth", "currentCSSZoom"].map(name => getter(Element, name));
  const widthOf = getter(HTMLElement, "offsetWidth");
  const stylesOf = method(Element, "computedStyleMap");
  if (!box) return;
  const around = [];
  for (let at = box; at; at = up(at)) around.push(at);
  const small = flat(root).filter(el => !around.includes(el) && innerHeightOf(el) && fullHeight(el) > innerHeightOf(el) + 1 &&
    /^(?:auto|scroll)$/.test(getComputedStyle(el).overflowY)).map(el => [el, getComputedStyle(el).height]);
  const px = value => parseFloat(value) || 0;
  // The outermost first: where each stands inside the next one, and in the window.
  const inward = [...around].reverse().filter(el => el !== root && el !== body);
  const scrolledBy = getter(Element, "scrollTop");
  const placeOf = el => {
    const { left, right, top } = rectOf(el);
    return { left, right, top, inside: top - rectOf(up(el)).top + scrolledBy(up(el)) };
  };
  // What a part hides at its side, as an open window has it, nobody misses.
  const wide = el => fullWidth(el) - innerWidthOf(el);
  const hides = new Set(around.filter(el => wide(el) > 1 && /^(?:hidden|clip)$/.test(getComputedStyle(el).overflowX)));
  const own = new Map(around.map(el => [el, styleOf(el)?.cssText ?? ""]));
  const seen = new Map(inward.map(el => [el, placeOf(el)]));
  const fixed = [];
  const corrected = [];
  const changes = around.map(el => {
    const style = getComputedStyle(el);
    const outer = up(el);
    const row = outer && getComputedStyle(outer);
    const values = { height: "auto", "max-height": "none" };
    if (style.contain !== "none") values.contain = "none";
    if (style.containerType === "size") values["container-type"] = "inline-size";
    // A shift by a part of its own height would grow with it, and the print breaks its pages as if nothing were shifted:
    // what an element is moved up or down becomes a place (below).
    const shifted = el !== root && el !== body && (!/^(?:none|matrix\(1, 0, 0, 1, .+, 0\))$/.test(style.transform) || / /.test(style.translate));
    if (shifted) {
      const [, , sideways] = style.transform.match(/^matrix\((1, 0, 0, 1, )(.+), .+\)$/) ?? [];
      const part = String(stylesOf(el).get("transform")).includes("%") && el instanceof HTMLElement && widthOf(el);
      if (sideways) values.transform = "translateX(" + (part ? sideways / part * 100 + "%" : sideways + "px") + ")";
      else if (style.transform !== "none") values.transform = style.transform;
      if (style.translate !== "none") values.translate = style.translate.match(/calc\(.*?\)(?= |$)|\S+/)[0] + " 0px";
      if (style.position === "static" || style.position === "relative") {
        Object.assign(values, { position: "relative", top: style.position === "static" ? "0px" : style.top, bottom: "auto" });
        corrected.push([el, "top"]);
      }
    }
    if (el === root || el === body) {
      if (style.position === "fixed") Object.assign(values, { position: "static" });
    } else if (style.position === "fixed") {
      // From now on its place counts from the nearest element around it that has one, not from the window: its used
      // values first, and then as far on as it is off (below).
      fixed.push(el);
      Object.assign(values, { position: "absolute", top: style.top, bottom: "auto", left: style.left, right: "auto",
        width: style.width, "min-width": "0", "max-width": "none",
        "margin-top": style.marginTop, "margin-left": style.marginLeft, "margin-right": style.marginRight });
    } else if (style.position === "absolute") {
      Object.assign(values, { position: "absolute", top: style.top, bottom: "auto", "margin-top": style.marginTop }); // its margin can be worked out
      if (shifted) corrected.push([el, "top"]);
    } else if (style.position === "relative" && !shifted) {
      Object.assign(values, { top: style.top, bottom: "auto" }); // it can be a part of the height around it
    } else if (/layout|paint|strict|content/.test(style.contain) && style.position === "static" && !shifted) {
      // It holds what is placed in it, and must go on doing so without that.
      Object.assign(values, { position: "relative", top: "auto", right: "auto", bottom: "auto", left: "auto" });
    }
    // Wide things stay cut at the box's sides, as they were.
    if (el !== root && style.overflowY !== "visible") Object.assign(values, { "overflow-x": "clip", "overflow-y": "visible" });
    const column = row && /flex$/.test(row.display) && row.flexDirection.startsWith("column");
    if (column) values.flex = "0 0 auto";
    // One that stood in the middle of a higher element, and now fills it. In a column with something above it, all of it
    // goes to the top together.
    const under = column && [...kids(outer)].slice(0, [...kids(outer)].indexOf(el)).some(each => typeOf(each) === 1 && rectOf(each).height &&
      !/^(?:absolute|fixed)$/.test(getComputedStyle(each).position));
    if (row && !under && /(?:flex|grid)$/.test(row.display) && !/^(?:absolute|fixed)$/.test(style.position)) corrected.push([el, "margin-top", column]);
    if (/grid$/.test(style.display)) values["grid-template-rows"] = style.gridTemplateRows.replace(/[\d.]+px/g, "minmax($&, auto)");
    return [el, values];
  });
  // What is placed absolutely does not make the element taller in which it is placed: that one must grow by itself,
  // with the room that was left below for a bar.
  const placed = around.flatMap(el => {
    if (el === root || el === body || !/^(?:absolute|fixed)$/.test(getComputedStyle(el).position)) return [];
    const base = around.slice(around.indexOf(el) + 1).find(each => getComputedStyle(each).position !== "static");
    const below = Math.max(0, (base ? rectOf(base).bottom : innerHeight) - rectOf(el).bottom);
    // Without such an element a bar starts from the window: then the document element holds them both.
    return base || below > 1 ? [[el, base ?? root, below]] : [];
  });
  for (const [el, height] of small) put(el, { height, "min-height": height, "max-height": height });
  for (const [el, values] of changes) put(el, values);
  if (placed.some(([, base]) => base === root) && getComputedStyle(root).position === "static") put(root, { position: "relative" });
  const move = (el, name, by) => {
    by /= zoomOf(el) || 1;
    if (Math.abs(by) > 0.5) put(el, { [name]: px(getComputedStyle(el).getPropertyValue(name)) + by + "px" });
  };
  const putBack = () => { for (const el of inward) {
    const [was, is] = [seen.get(el), placeOf(el)];
    if (fixed.includes(el)) {
      move(el, "top", was.top - is.top);
      move(el, "left", was.left - is.left);
      continue;
    }
    const [, name, column] = corrected.find(([each]) => each === el) ?? [];
    const by = was.inside - is.inside;
    if (name === "top") move(el, name, by);
    else if (name && by > 0.5) {
      if (!column) put(el, { "align-self": "start" });
      move(el, name, was.inside - placeOf(el).inside);
    }
  } };
  ao.stretch = room => { for (const [el, base, below] of placed) {
    const needed = (rectOf(el).bottom - rectOf(base).top) * room + below;
    if (rectOf(base).height >= needed) continue;
    const style = getComputedStyle(base);
    const edges = style.boxSizing === "border-box" ? 0
      : ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"].reduce((sum, name) => sum + parseFloat(style[name]), 0);
    put(base, { "min-height": needed - edges + "px" });
  } };
  // An element that grows moves what is centred in it, and what has moved needs room.
  for (let i = 0; i < 2; i++) {
    ao.stretch(1);
    putBack();
  }
  ao.stretch(1);
  // While the window is as wide as the sheet: each fixed one goes where the page itself puts it in such a window, beside
  // what else stands there. Only a line that would stand off the sheet makes it narrower, and never narrower than what
  // cannot be broken in it, such as a table, had in the window: then the browser prints the whole page smaller.
  ao.placeAgain = () => {
    if (!fixed.length) return;
    const lifted = around.map(el => [styleOf(el), styleOf(el)?.cssText]);
    for (const el of around) if (styleOf(el)) styleOf(el).cssText = own.get(el) + ";transition:none!important";
    const there = new Map(fixed.map(el => [el, rectOf(el)]));
    for (const [style, text] of lifted) if (style) style.cssText = text;
    for (const el of inward) {
      const at = there.get(el);
      if (!at || !at.width && !at.height) continue;
      let [left, right] = [Math.max(0, at.left), Math.min(innerWidth, at.right)];
      const least = innerWidth / 4;
      if (right - left < least) {
        left = Math.max(0, Math.min(left, innerWidth - least));
        right = left + least;
      }
      const is = rectOf(el);
      move(el, "width", right - left - (is.right - is.left));
      move(el, "left", left - rectOf(el).left);
    }
    // A page read from right to left is printed from its right edge on: there a wider pane would lose the ends of its lines.
    if (getComputedStyle(root).direction === "rtl" || getComputedStyle(box).direction === "rtl") return;
    const beside = flat(root).filter(el => !around.includes(el) && /^(?:absolute|fixed)$/.test(getComputedStyle(el).position) && isVisible(el, { visibilityProperty: true }));
    for (const el of around.filter(each => there.get(each)?.width)) {
      if (around.slice(0, around.indexOf(el) + 1).some(each => hides.has(each))) continue;
      const inside = around.slice(0, around.indexOf(el) + 1).filter(each => styleOf(each));
      const clip = inside.map(each => styleOf(each).cssText);
      for (const each of inside) put(each, { "overflow-x": "visible" });
      const cut = Math.max(0, ...inside.map(wide)) * (zoomOf(el) || 1);
      const [was, is] = [seen.get(el), rectOf(el)];
      // As far as nothing stands beside it.
      const within = new Set(flat(el));
      const next = Math.min(...beside.filter(each => !within.has(each)).map(rectOf).filter(at => at.right > at.left && at.bottom > is.top && at.left >= is.right - 1 && at.left < innerWidth - 1).map(at => at.left));
      const more = Math.min(cut, was.right - was.left - (is.right - is.left), next - is.right);
      inside.forEach((each, i) => { styleOf(each).cssText = clip[i]; });
      if (more > 1) {
        move(el, "width", more);
        move(el, "left", is.left - rectOf(el).left); // a shift by a part of its width has grown
      }
    }
  };
})()`;

/**
 * Parts that a page shows only while they stand in the window (FR-1080). While the app scrolls, `ao.look(leaving)`
 * notes how each looked when it stood there; where it was still on its way, how it was going to look. `ao.finish()`
 * gives those that were hidden before a reader came to them, and are hidden again, the look a reader saw.
 */
export const WATCH_PARTS = String.raw`(() => {
  const { getter, method, rectOf, up, flat, put, inWindow, matches, homeOf, fullHeight } = ao;
  const textOf = getter(Node, "textContent");
  const holds = method(Node, "contains");
  // All looks together may take this long. After that, parts that hide again are no longer noted.
  const LOOKS_MS = 1300;
  const REST = { opacity: "1", visibility: "visible", "clip-path": "none", filter: "none", transform: "none", translate: "none", scale: "none", rotate: "none" };
  const NAMES = Object.entries({ ...REST, "clip-path": "clipPath" }).map(([name, value]) => [name, name === "clip-path" ? value : name]);
  const state = el => {
    const style = getComputedStyle(el);
    return Object.fromEntries(Object.keys(REST).map(name => [name, style.getPropertyValue(name)]));
  };
  const veiled = ({ filter }) => /blur|opacity/.test(filter);
  const lessShown = (a, b) => +a.opacity < b.opacity - 0.02 || a.visibility !== "visible" && b.visibility === "visible" ||
    a["clip-path"] !== "none" && b["clip-path"] === "none" || veiled(a) && !veiled(b);
  const isHidden = now => +now.opacity < 0.5 || lessShown({ ...now, opacity: 1 }, REST);
  // The animations of each element, asked of the page once for all: every element asked by itself looks through all of them.
  const allRunning = () => {
    const homes = new Map();
    return el => {
      const home = homeOf(el);
      let byTarget = homes.get(home);
      if (!byTarget) {
        homes.set(home, byTarget = new Map());
        const type = [Document, ShadowRoot].find(type => home instanceof type);
        for (const animation of type ? method(type, "getAnimations")(home) : []) {
          const { target, pseudoElement } = animation.effect ?? {};
          if (!target || pseudoElement) continue;
          if (byTarget.has(target)) byTarget.get(target).push(animation); else byTarget.set(target, [animation]);
        }
      }
      return byTarget.get(el) ?? [];
    };
  };
  // Where the running animations and transitions of an element end. The endless ones have no end.
  const ends = (el, now, running) => {
    const goal = { ...now };
    let falls = false;
    for (const animation of running(el)) {
      const { effect } = animation;
      if (!effect || animation.playState !== "running" || !Number.isFinite(effect.getComputedTiming().endTime)) continue;
      const frames = effect.getKeyframes();
      const last = frames.at(animation.playbackRate < 0 || effect.getTiming().direction === "reverse" ? 0 : -1);
      for (const [name, key] of NAMES) if (last?.[key] !== undefined) goal[name] = String(last[key]);
      if (animation instanceof CSSTransition && lessShown(goal, now)) falls = true;
    }
    return { goal, falls };
  };

  const parts = new Map();
  let count = -1;
  let cost = 0;
  let turn = 0;
  let measured = -1;
  function collect() {
    // Look for more of them at every stop; on a very large page, where that takes long, only when it has grown.
    const size = method(Document, "getElementsByTagName")(document, "*").length;
    if (size === count && cost > 20) return;
    const start = performance.now();
    const first = count < 0;
    count = size;
    for (const el of flat(ao.root)) {
      if (parts.has(el)) continue;
      const now = state(el);
      const outer = up(el);
      const own = +now.opacity < 1 || now["clip-path"] !== "none" || veiled(now) ||
        now.visibility !== "visible" && !(outer && getComputedStyle(outer).visibility === now.visibility);
      if (own || first && inWindow(rectOf(el))) parts.set(el, { now, wasHidden: isHidden(now), dark: new Set(), waits: 0 });
    }
    cost = performance.now() - start;
  }
  ao.spent = 0;
  ao.look = leaving => {
    if (ao.spent >= LOOKS_MS || !ao.root) return false; // a page can be without any element
    const start = performance.now();
    collect();
    if (leaving) turn++;
    const running = allRunning();
    let waiting = false;
    // As long as the page keeps its height, what was far from the window need not be measured again at every look.
    const above = ao.box ? NaN : -rectOf(ao.root).top;
    const height = fullHeight(ao.root);
    const known = measured === height;
    measured = height;
    for (const [el, part] of parts) {
      if (ao.spent + performance.now() - start > LOOKS_MS) { measured = -1; break; }
      if (known && (part.end < above - 3 * innerHeight || part.start > above + 4 * innerHeight)) continue;
      const rect = rectOf(el);
      part.start = rect.top + above;
      part.end = rect.bottom + above;
      if (rect.bottom < -innerHeight || rect.top > 2 * innerHeight) continue; // looked at when the window comes near
      const was = part.now;
      const now = part.now = state(el);
      if (isHidden(now)) { part.wasHidden = true; part.dark.add(turn); }
      if (!leaving || !part.wasHidden || !inWindow(rect)) continue;
      const { goal } = ends(el, now, running);
      // A script that moves the part frame by frame says nothing about its goal. What becomes clearer goes on until it is clear.
      const rises = goal.opacity === now.opacity && +now.opacity > +was.opacity + 0.004;
      const sinks = goal.opacity === now.opacity && +now.opacity < was.opacity - 0.004;
      if (rises) goal.opacity = "1";
      if (sinks) goal.opacity = "0";
      if (rises || goal.opacity === "1") {
        for (const name of Object.keys(REST)) if (goal[name] === now[name] && now[name] !== was[name]) goal[name] = REST[name];
      }
      // What was found while it moved gives way only to what is clearer, to another sign of moving, or to rest.
      const names = Object.keys(REST);
      const sure = names.some(name => name !== "opacity" && now[name] !== was[name]) || names.every(name => goal[name] === now[name]);
      if (!part.best || lessShown(part.best, goal) || sure && !lessShown(goal, part.best)) Object.assign(part, { best: goal, turn });
      // It becomes clear, but stands where it was before: one more look tells whether it moves there as well.
      const maybeMoves = goal.opacity !== now.opacity && ["transform", "translate", "scale"].some(name => now[name] !== "none" && goal[name] === now[name]);
      if ((isHidden(goal) || maybeMoves) && part.waits < 2 && (textOf(el).trim() || matches(el, "img, svg, :has(img, svg)"))) {
        part.waits++;
        waiting = true;
      }
    }
    ao.spent += performance.now() - start;
    return waiting;
  };
  const staysInWindow = el => {
    for (let at = el; at; at = up(at)) if (/^(?:fixed|sticky)$/.test(getComputedStyle(at).position)) return true;
    return false;
  };
  ao.finish = () => {
    const changes = [];
    const last = new Map([...parts].map(([el]) => [el, state(el)]));
    const running = allRunning();
    // Two things that take turns in one place: the other one stands there now.
    const standing = [...parts].filter(([el, { dark }]) => dark.size && !isHidden(last.get(el))).map(([el, { dark }]) => [el, dark, rectOf(el)]);
    const replaced = (el, part) => {
      const a = rectOf(el);
      return standing.some(([other, dark, b]) => {
        const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return width > 0 && height > 0 && width * height > 0.8 * a.width * a.height &&
          other !== el && dark.has(part.turn) && !holds(other, el) && !holds(el, other);
      });
    };
    for (const [el, part] of parts) {
      const now = last.get(el);
      const { goal, falls } = ends(el, now, running);
      const paler = +now.opacity < goal.opacity;
      if (part.best && (paler || lessShown(now, part.best)) && !lessShown(part.best, goal) && !staysInWindow(el) && !replaced(el, part)) changes.push([el, part.best]);
      else if (paler || lessShown(now, goal) || falls) changes.push([el, goal]);
    }
    for (const [el, values] of changes) put(el, values);
  };
  ao.look(false);
  ao.spent = 0; // the first look finds the parts, and is not one of those on the way
})()`;

/**
 * The page's elements as they are written down: `ao.copy()` is the document element with the text of open components
 * and of frames of the same origin put in as ordinary elements, where they stand in the page (FR-1079). The copy
 * lives in a document of its own, where nothing runs and nothing is fetched. `ao.words()` is the text a reader sees.
 * What comes from a component or a frame brings no style sheet, title or description of its own.
 */
export const COPY_PAGE = String.raw`(() => {
  const { getter, method, parentOf, childrenOf, typeOf, nameOf, shadowOf, slotOf, root, rectOf, up, flat, isVisible, attributeOf, mark } = ao;
  const XHTML = "http://www.w3.org/1999/xhtml";
  const spaceOf = getter(Element, "namespaceURI");
  const textOf = getter(HTMLElement, "innerText");
  const append = method(Element, "append");
  const baseOf = getter(Node, "baseURI");
  const shownIn = method(Element, "getClientRects");
  const bodyOf = getter(Document, "body");
  const rootOf = getter(Document, "documentElement");
  /** The document of a frame that is of the page's own origin and that a reader sees. */
  const inFrame = el => {
    if (spaceOf(el) !== XHTML || !/^i?frame$/.test(nameOf(el))) return null;
    const inner = el.contentDocument; // null for another origin
    const { width, height } = rectOf(el);
    return inner && bodyOf(inner) && width > 1 && height > 1 && isVisible(el, { visibilityProperty: true }) ? inner : null;
  };
  const isBlank = node => typeOf(node) !== 1 && !(typeOf(node) === 3 && node.data.trim());

  ao.copy = () => {
    const make = Reflect.get(Document.prototype, "implementation", document);
    const inert = Reflect.get(Document.prototype, "contentType", document) === "text/html"
      ? make.createHTMLDocument("") : make.createDocument(null, null);
    const element = name => inert.createElementNS(XHTML, name);
    let copy;
    const later = [];
    const stack = [[root, null, {}]];
    const add = (nodes, to, where) => { for (let i = nodes.length - 1; i >= 0; i--) stack.push([nodes[i], to, where]); };
    while (stack.length) {
      const [node, to, where] = stack.pop();
      const put = made => { if (to) append(to, made); else copy = made; return made; };
      if (typeOf(node) !== 1) { put(inert.importNode(node, false)); continue; }
      const html = spaceOf(node) === XHTML;
      const name = nameOf(node);
      if (name === "script") continue; // never kept, so not measured either
      if (where.inner && (name === "style" || html && /^(?:link|meta|base|title)$/.test(name))) continue;
      if (html && name === "template") { put(inert.importNode(node, true)); continue; }
      const framed = inFrame(node);
      if (framed) {
        const inside = bodyOf(framed);
        const made = put(element("div"));
        for (const key of ["dir", "lang"]) {
          const value = attributeOf(inside, key) ?? attributeOf(rootOf(framed), key);
          if (value) mark(made, key, value);
        }
        // Without a direction of its own the text would take the one of the page around it.
        const { direction } = getComputedStyle(inside);
        if (!attributeOf(made, "dir") && direction !== getComputedStyle(node).direction) mark(made, "dir", direction);
        add(childrenOf(inside), made, { inner: true, frame: true });
        continue;
      }
      if (html && name === "slot" && where.outer) {
        const given = node.assignedNodes();
        if (given.length) add(given, to, where.outer); else add(childrenOf(node), to, where);
        continue;
      }
      if (html && name === "frameset") {
        add(childrenOf(node), put(element(parentOf(node) === root ? "body" : "div")), where);
        continue;
      }
      const made = put(inert.importNode(node, false));
      if (where.inner && getComputedStyle(node).display === "none") mark(made, "hidden", "");
      if (where.frame) for (const key of ["href", "src"]) {
        const address = attributeOf(made, key) !== null && URL.parse(attributeOf(made, key), baseOf(node));
        if (address) mark(made, key, address.href);
      }
      const shadow = shadowOf(node);
      if (!shadow) { add(childrenOf(node), made, where); continue; }
      // What the component has no slot for is not shown. It was always in the kept HTML, and stays there, hidden.
      const unseen = [...childrenOf(node)].filter(child => typeOf(child) === 1 ? !slotOf(child) : typeOf(child) === 3 && !child.assignedSlot);
      if (unseen.some(child => !isBlank(child))) {
        const aside = element("div");
        mark(aside, "hidden", "");
        add(unseen, aside, where);
        later.push([made, aside]);
      }
      // Without its style sheet a component is a run of text. One that stood as a block still does.
      const block = !/^(?:inline|contents|none)/.test(getComputedStyle(node).display);
      add(childrenOf(shadow), block ? method(Node, "appendChild")(made, element("div")) : made, { ...where, inner: true, outer: where });
    }
    for (const [host, aside] of later) append(host, aside);
    return copy;
  };

  ao.words = (top = root) => {
    if (!top || spaceOf(top) !== XHTML) return "";
    const all = flat(top);
    let text = shownIn(top).length ? textOf(top).trim() : "";
    for (const el of all) {
      const shadow = shadowOf(el);
      if (shadow) for (const node of childrenOf(shadow)) {
        text += " " + (typeOf(node) === 3 ? node.data : typeOf(node) === 1 && spaceOf(node) === XHTML && !/^(?:style|script|template)$/.test(nameOf(node)) ? textOf(node) : "").trim();
      }
      const framed = inFrame(el);
      if (framed) text += " " + ao.words(rootOf(framed));
    }
    return text.trim();
  };
})()`;

/** Whether the first window shows a question in place of the page (FR-1081). `ao.words()` must be there. */
export const LOOKS_BLOCKED = String.raw`(() => {
  const { method, root, body, shadowOf, nameOf, rectOf, up, flat, fixedToWindow, matches, isVisible, attributeOf } = ao;
  const text = ao.words();
  if (text.length < 200) return true;

  // A short page with a button to accept or to agree: English, German, French, Spanish, Russian, Persian, Arabic, Turkish.
  const AGREE = new RegExp("(?<!\\p{L})(?:accept|agree|allow all|" +
    "akzeptieren|akzeptiere|annehmen|zustimmen|stimme\\b.{0,20}\\bzu|einverstanden|" +
    "accepter|accepte|d'accord|aceptar|acepto|de acuerdo|" +
    "принять|принимаю|согласен|согласна|согласиться|соглашаюсь|" +
    "می ?پذیرم|پذیرفتن|پذیرش|موافقم|قبول|" +
    "اقبل|أقبل|اوافق|أوافق|(?:ال)?موافق[ةه]?|" +
    "kabul|onaylıyorum)(?!\\p{L})", "u");
  const label = el => (Reflect.get(HTMLElement.prototype, "innerText", el) || attributeOf(el, "value") || attributeOf(el, "aria-label") || "")
    .normalize("NFKC").toLowerCase().replace(/[\u200c\u0307]/g, "").replace(/’/g, "'").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\s+/g, " ").trim();
  const seen = el => isVisible(el, { visibilityProperty: true, opacityProperty: true });
  if (text.length <= 1500) {
    for (const el of flat(root)) {
      if (!(el instanceof HTMLElement) || !matches(el, "button, [role=button], input[type=button], input[type=submit], a[class*=btn i], a[class*=button i]")) continue;
      const words = label(el);
      if (words.length <= 60 && AGREE.test(words) && seen(el) && rectOf(el).width) return true;
    }
  }

  // Something fixed, or a dialog, over most of the first window. What holds most of the text is the page itself.
  const covers = new Map();
  const isCover = el => {
    const dialog = matches(el, "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]");
    if (el === root || el === body || !dialog && !fixedToWindow(el) || !seen(el)) return false;
    const style = getComputedStyle(el);
    const words = ao.words(el).length;
    if (style.zIndex < 0 || !dialog && words > text.length / 2) return false;
    // An empty layer covers nothing, and a picture behind the text is no question.
    return words > 0 || nameOf(el) === "iframe" || style.backgroundImage === "none" && !/^(?:transparent|.*[,/] ?0\))$/.test(style.backgroundColor);
  };
  const at = (x, y) => {
    let el = method(Document, "elementFromPoint")(document, x, y);
    for (let shadow; el && (shadow = shadowOf(el));) {
      const inner = shadow.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  let covered = 0;
  for (let row = 0; row < 10; row++) for (let column = 0; column < 16; column++) {
    for (let el = at(innerWidth * (column + 0.5) / 16, innerHeight * (row + 0.5) / 10); el; el = up(el)) {
      if (!covers.has(el)) covers.set(el, isCover(el));
      if (covers.get(el)) { covered++; break; }
    }
  }
  return covered > 80;
})()`;
