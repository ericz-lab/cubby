// annotate.js: text highlights, no dependencies (browser JS).
//
// Anchoring (by quoted text, not by DOM structure, so highlights come back after the content is drawn again):
//   a highlight = { id, quote (the selected text), prefix/suffix (~30 characters around it, to tell repeats apart), note (optional) }
//   to restore, find the quote in the container's text; with several hits, prefix/suffix pick the best;
//   a range across elements is wrapped text node by text node in <mark data-hl="id"> (from the end, so offsets stay valid).
// The page stores highlights; this only captures a selection, draws highlights and clears them.
//
// Usage:
//   Annotate.capture(root)            → {quote, prefix, suffix} | null  (the current selection)
//   Annotate.apply(root, highlights)  → draws the highlights as <mark>; ones with a note get .has-note
//   Annotate.clear(root)              → removes every <mark data-hl>
window.Annotate = (function () {
  // the container's text, and where each text node starts in it
  function textIndex(root) {
    const nodes = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let text = '', n
    while ((n = walker.nextNode())) { nodes.push({ node: n, start: text.length }); text += n.nodeValue }
    return { text, nodes }
  }

  function contextScore(text, pos, hl) {
    let s = 0
    if (hl.prefix && text.slice(Math.max(0, pos - hl.prefix.length), pos) === hl.prefix) s += 2
    if (hl.suffix) {
      const e = pos + hl.quote.length
      if (text.slice(e, e + hl.suffix.length) === hl.suffix) s += 2
    }
    return s
  }

  // where a highlight sits in the container's text: [start, end) or null
  function locate(root, hl) {
    const { text } = textIndex(root)
    const cands = []
    let i = -1
    while ((i = text.indexOf(hl.quote, i + 1)) !== -1) cands.push(i)
    if (!cands.length) return null
    cands.sort((a, b) => contextScore(text, b, hl) - contextScore(text, a, hl))
    return [cands[0], cands[0] + hl.quote.length]
  }

  // wrap [start, end) in <mark>, text node by text node from the end, so splitText leaves the rest's offsets alone
  function wrap(root, start, end, id, hasNote) {
    const { nodes } = textIndex(root)
    const segs = []
    for (const { node, start: ns } of nodes) {
      const ne = ns + node.nodeValue.length
      const s = Math.max(start, ns), e = Math.min(end, ne)
      if (s < e) segs.push({ node, from: s - ns, to: e - ns })
    }
    for (const seg of segs.reverse()) {
      const r = document.createRange()
      r.setStart(seg.node, seg.from)
      r.setEnd(seg.node, seg.to)
      const mark = document.createElement('mark')
      mark.dataset.hl = String(id)
      if (hasNote) mark.classList.add('has-note')
      r.surroundContents(mark)  // the range lies in one text node, so surroundContents is safe
    }
  }

  function apply(root, highlights) {
    for (const hl of highlights || []) {
      const range = locate(root, hl)
      if (range) wrap(root, range[0], range[1], hl.id, !!(hl.note && hl.note.trim()))
    }
  }

  // the current selection (inside root, not empty) as its anchor; ctx is how much text around it to keep
  function capture(root, ctx = 30) {
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return null
    const quote = sel.toString()
    if (!quote.trim() || quote.length > 2000) return null
    // where the selection starts in root's text: the length of a range from root's start to it
    const pre = range.cloneRange()
    pre.selectNodeContents(root)
    pre.setEnd(range.startContainer, range.startOffset)
    const start = pre.toString().length
    const { text } = textIndex(root)
    return {
      quote,
      prefix: text.slice(Math.max(0, start - ctx), start),
      suffix: text.slice(start + quote.length, start + quote.length + ctx),
    }
  }

  function clear(root) {
    root.querySelectorAll('mark[data-hl]').forEach((m) => m.replaceWith(...m.childNodes))
    root.normalize()
  }

  return { apply, capture, clear, locate }
})()
