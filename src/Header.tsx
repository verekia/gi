import Head from 'next/head'

export function Header({ dimension }: { dimension: '3D' | '2D' }) {
  const lab = dimension === '3D'
  const title = lab ? 'GI experiments · 3D Lighting Lab' : 'GI experiments · 2D Lighting Playground'

  return (
    <>
      <Head>
        <title>{title}</title>
      </Head>
      <header>
        <img src="/mark.svg" alt="" width="32" height="32" />
        <h1>GI experiments</h1>
        {/* Full-page navigation releases the current renderer and its GPU resources. */}
        <nav aria-label="Playground">
          <a href="/" aria-current={lab ? 'page' : undefined}>
            3D
          </a>
          <a href="/2d/" aria-current={lab ? undefined : 'page'}>
            2D
          </a>
        </nav>
        {lab && (
          <button id="compare" aria-haspopup="dialog" aria-controls="comparison">
            <i data-icon="table" />
            Compare methods
          </button>
        )}
        <button id="info" aria-haspopup="dialog" className="quiet" aria-label="How it works">
          <i data-icon="book" />
          How it works
        </button>
        <a
          className="repo"
          href="https://github.com/verekia/gi"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GI experiments on GitHub"
          title="View source on GitHub"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.757-1.333-1.757-1.089-.745.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.807 1.305 3.492.998.108-.776.417-1.305.76-1.605-2.665-.305-5.466-1.334-5.466-5.931 0-1.31.467-2.381 1.235-3.221-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23a11.5 11.5 0 0 1 3-.405c1.02 0 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.911 1.23 3.221 0 4.609-2.805 5.624-5.475 5.921.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
          </svg>
          <span>GitHub</span>
        </a>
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
