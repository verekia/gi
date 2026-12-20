import type { ReactNode } from 'react'

export function Guide({ children }: { children: ReactNode }) {
  return (
    <dialog className="guide" aria-labelledby="guide-title">
      <form method="dialog">
        <h2 id="guide-title">How it works</h2>
        <button id="close" aria-label="Close">
          <i data-icon="close" />
        </button>
      </form>
      {children}
    </dialog>
  )
}
