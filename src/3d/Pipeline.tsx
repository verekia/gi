import type { ReactNode } from 'react'

function Source({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  return (
    <div className={'flow-node ' + id}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        {children}
      </svg>
      <strong>{name}</strong>
      <span data-flow={id} />
    </div>
  )
}

// The paths use the same three column centers as the nodes, even on phones.
export function Pipeline() {
  return (
    <figure className="pipeline" aria-label="Lighting pipeline for the selected scene">
      <figcaption>
        <strong>Lighting pipeline</strong>
        <span data-flow="scene" />
      </figcaption>
      <div className="flow-grid">
        <Source id="lamps" name="Lamps">
          <path d="M9 18v-2a7 7 0 1 1 6 0v2Zm1 3h4M12 14v-4m-2-1 2 2 2-2" />
        </Source>
        <Source id="sun" name="Sun">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
        </Source>
        <Source id="ambient" name="Ambient">
          <path d="M2 16h20M5 20h14M6 13a6 6 0 0 1 12 0M12 2v2M3 6l2 2m16-2-2 2" />
        </Source>
        <svg className="flow-lines" viewBox="0 0 300 32" preserveAspectRatio="none" aria-hidden="true">
          <path className="lamps" d="M50 0v12" />
          <path className="sun" d="M150 0v12" />
          <path className="direct" d="M150 12H50v18m-4-5 4 5 4-5" />
          <path className="live-path bounce" d="M150 12v18m-4-5 4 5 4-5" />
          <path className="ambient" d="M250 0v32" />
        </svg>
        <div className="flow-node direct">
          <strong>Direct</strong>
          <span data-flow="direct" />
        </div>
        <div className="flow-node bounce">
          <strong>Bounce</strong>
          <span data-flow="bounce" />
        </div>
        <div className="flow-bypass ambient" aria-hidden="true" />
        <svg className="flow-lines" viewBox="0 0 300 32" preserveAspectRatio="none" aria-hidden="true">
          <path className="direct" d="M50 0v7q0 7 7 7h93" />
          <path className="bounce" d="M150 0v14" />
          <path className="ambient" d="M250 0v7q0 7-7 7h-93" />
          <path d="M150 14v16m-4-5 4 5 4-5" />
        </svg>
        <div className="flow-node result">
          <strong>Surface shading</strong>
          <span data-flow="surface" />
        </div>
        <svg className="flow-lines" viewBox="0 0 300 24" preserveAspectRatio="none" aria-hidden="true">
          <path d="M150 0v22m-4-5 4 5 4-5" />
        </svg>
        <div className="flow-node result">
          <strong data-flow="output" />
          <span data-flow="effects" />
        </div>
      </div>
      <p data-flow="explanation" />
      <details hidden id="flow-timing">
        <summary>
          Last GPU sample <span data-flow="frame" />
        </summary>
        <dl>
          <dt>Lamp passes</dt>
          <dd data-flow="lampTime" />
          <dt>Lamp shadows</dt>
          <dd data-flow="lampShadowTime" />
          <dt>Sun shadow map</dt>
          <dd data-flow="sunTime" />
          <dt>GI passes</dt>
          <dd data-flow="giTime" />
          <dt>Draw and effects</dt>
          <dd data-flow="drawTime" />
        </dl>
        <p>
          Passes can overlap. The frame spans the first start to the last finish. Draw time includes per-pixel lighting.
          Lamp shadows measures shadow map updates. Shared grid checks run inline during lighting. For Analytic shadows
          it measures the lists of blockers. A cached pass needed no update in this sample.
        </p>
      </details>
    </figure>
  )
}
