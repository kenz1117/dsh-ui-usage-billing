import { useLayoutEffect, useState } from 'react'

/** Match the plot to its actual panel, including a narrow host sidebar on a wide screen. */
export function useChartWidth() {
  const [container, measure] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(680)
  useLayoutEffect(() => {
    if (!container) return
    const update = () => {
      if (container.clientWidth) setWidth(Math.min(680, Math.max(250, container.clientWidth)))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(container)
    return () => observer.disconnect()
  }, [container])
  return { width, measure }
}

/** Reduce only date labels. Keep both endpoints and every daily column. */
export function dateTicks(days: number, plotWidth: number): number[] {
  if (days < 2) return days ? [0] : []
  const count = Math.min(days, 8, Math.max(2, Math.floor(plotWidth / 42)))
  return Array.from({ length: count }, (_, i) => Math.round(i * (days - 1) / (count - 1)))
}
