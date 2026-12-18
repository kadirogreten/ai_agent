import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from './api'

export type AsyncState<T> =
  | { status: 'loading'; data: T | null; error: null }
  | { status: 'ok'; data: T; error: null }
  | { status: 'error'; data: T | null; error: ApiError }

/** Veri yükleme kancası: yarış durumuna karşı korumalı, yeniden yüklerken eski veriyi korur. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): AsyncState<T> & { reload: () => void } {
  const [state, setState] = useState<AsyncState<T>>({ status: 'loading', data: null, error: null })
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    const my = ++seq.current
    setState((s) => ({ status: 'loading', data: s.data, error: null }))
    fn().then(
      (data) => { if (my === seq.current) setState({ status: 'ok', data, error: null }) },
      (e) => {
        if (my !== seq.current) return
        const err = e instanceof ApiError ? e : new ApiError(0, 'Beklenmeyen bir hata oluştu')
        setState((s) => ({ status: 'error', data: s.data, error: err }))
      },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { ...state, reload }
}
