import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from '../api/client'
import type { SegmentResult } from './api'
import type { SegmentClick } from './labels'

/** Click-driven interactive segmentation: accumulates clicks and re-runs the model after each one. */
export function useSegmentSession(
  run: (clicks: SegmentClick[], previousPoints?: [number, number][]) => Promise<SegmentResult>,
  resetKey: string,
) {
  const [clicks, setClicks] = useState<SegmentClick[]>([])
  const [preview, setPreview] = useState<SegmentResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)
  const clicksRef = useRef<SegmentClick[]>([])
  const previewRef = useRef<SegmentResult | null>(null)
  const runRef = useRef(run)
  runRef.current = run

  const apply = useCallback(async (next: SegmentClick[]) => {
    clicksRef.current = next
    setClicks(next)
    const id = ++requestId.current
    if (next.length === 0) {
      previewRef.current = null
      setPreview(null)
      setError(null)
      setBusy(false)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await runRef.current(next, previewRef.current?.points)
      if (id !== requestId.current) return
      previewRef.current = result
      setPreview(result)
    } catch (err) {
      if (id !== requestId.current) return
      previewRef.current = null
      setPreview(null)
      setError(errorMessage(err, 'Interactive segmentation failed'))
    } finally {
      if (id === requestId.current) setBusy(false)
    }
  }, [])

  const addClick = useCallback((click: SegmentClick) => void apply([...clicksRef.current, click]), [apply])
  const undo = useCallback(() => void apply(clicksRef.current.slice(0, -1)), [apply])
  const clear = useCallback(() => void apply([]), [apply])

  useEffect(() => {
    void apply([])
  }, [resetKey, apply])

  return { clicks, preview, busy, error, addClick, undo, clear }
}

export function useAsyncAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = useCallback(async <T,>(action: () => Promise<T>, fallback: string): Promise<T | undefined> => {
    setBusy(true)
    setError(null)
    try {
      return await action()
    } catch (err) {
      setError(errorMessage(err, fallback))
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])

  return { busy, error, setError, run }
}
