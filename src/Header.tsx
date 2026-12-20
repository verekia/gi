import Head from 'next/head'

export function Header({ dimension }: { dimension: '3D' | '2D' }) {
  const lab = dimension === '3D'
  const title = lab ? 'RC experiments · 3D Lighting Lab' : 'RC experiments · 2D Lighting Playground'

  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>
      <header>
        <img src="/mark.svg" alt="" width="32" height="32" />
        <h1>RC experiments</h1>
        {/* Full-page navigation releases the current renderer and its GPU resources. */}
        <nav aria-label="Playground">
          <a href="/" aria-current={lab ? 'page' : undefined}>
            3D
          </a>
          <a href="/2d/" aria-current={lab ? undefined : 'page'}>
            2D
          </a>
        </nav>
        <button id="info" className="quiet" aria-label="How it works">
          <i data-icon="book" />
          How it works
        </button>
        {!lab && (
          <button id="save" className="boxed" aria-label="Export PNG">
            <i data-icon="download" />
            <span>Export PNG</span>
          </button>
        )}
      </header>
    </>
  )
}
