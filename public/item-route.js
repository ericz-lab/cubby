// The open item lives in the address as ?item=<id>: opening pushes a history entry, closing removes the
// parameter, and direct loads or back/forward restore it without adding entries. A slower earlier
// request never replaces a later one (or a close). load(id) → item; show(item | {loadError}); hide().
// A failed load is `loadError`, not `error`: a kept item has its own `error` field (e.g. a failed AI summary).
export function itemRoute({ location, history, window, load, show, hide }) {
  let request = 0

  function setUrl(id) {
    const url = new URL(location.href)
    if (id) url.searchParams.set('item', id)
    else url.searchParams.delete('item')
    if (url.href !== location.href) history.pushState(null, '', url)
  }

  async function open(id, updateUrl = true) {
    const mine = ++request
    hide()
    if (updateUrl) setUrl(id)
    try {
      const item = await load(id)
      if (mine === request) show(item)
    } catch (error) {
      if (mine === request) show({ loadError: error })
    }
  }

  function close() {
    request++
    hide()
    setUrl(null)
  }

  function restore() {
    const id = new URL(location.href).searchParams.get('item')
    if (id) open(id, false)
    else { request++; hide() }
  }

  window.addEventListener('popstate', restore)
  return { open, close, restore, current: () => new URL(location.href).searchParams.get('item') }
}
