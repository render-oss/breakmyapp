import { useCallback, useEffect, useState } from 'react'

let userId
export function setAccount(user) {
  userId = user?.id
}

export async function api(path, method = 'GET', data = {}) {
  const file = data instanceof File
  const headers = {}
  if (method !== 'GET') headers['Content-Type'] = file ? data.type : 'application/json'
  if (userId) headers['X-Waymark-User'] = String(userId)
  const response = await fetch('/api' + path, {
    method, headers,
    body: method === 'GET' ? undefined : file ? data : JSON.stringify(data)
  })
  if (response.status === 204) return
  if (response.status === 401 && path !== '/login') {
    window.location.replace('/login')
    return
  }
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

export function useResource(path) {
  const [data, setData] = useState()
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try {
      const result = await api(path)
      setData(result)
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }, [path])
  useEffect(() => { reload() }, [reload])
  return { data, setData, reload, error }
}

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, setError }
}
