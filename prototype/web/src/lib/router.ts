import { useEffect, useState } from 'react'

// Hash routing keeps the app a plain static site, and keeps share-link data in the #fragment, which browsers never send.

export interface Route {
  path: string[]
  query: URLSearchParams
}

function read(): Route {
  const raw = location.hash.replace(/^#\/?/, '')
  const [path, query = ''] = raw.split('?')
  return { path: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(query) }
}

export function useRoute() {
  const [route, setRoute] = useState(read)
  useEffect(() => {
    const on = () => {
      setRoute(read())
      window.scrollTo({ top: 0 })
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}

export function go(path: string) {
  location.hash = '#/' + path.replace(/^\/+/, '')
}

export function href(path: string) {
  return '#/' + path.replace(/^\/+/, '')
}
