import { formatGpuTime, formatLampShadows } from './frame-timing.js'
import { giNames, lampNames } from './methods.js'
import { scenes } from './routes.js'

export function updatePipeline(
  guide,
  plan,
  screen,
  sample,
  { sun, intensity, hasLamps, count, bounce, margin, view, viewName },
) {
  const flow = guide.querySelector('.pipeline')
  const write = (key, value) => {
    flow.querySelector('[data-flow="' + key + '"]').textContent = value
  }
  const node = (key, active, label) => {
    write(key, active ? label : 'Off')
    for (const el of flow.querySelectorAll('.' + key)) el.classList.toggle('off', !active)
  }
  const baked = plan.gi === 'apv'
  const hasSun = sun > 0
  const shadows = lampNames[plan.visibility]
  const ranked = plan.direct.budgeted && count > plan.direct.budget
  write('scene', scenes[plan.scene])
  node('lamps', hasLamps, count + ' · ' + intensity + '%')
  node('sun', hasSun, sun + '% · Shadow\u00a0map')
  node('ambient', screen.ambient > 0, Math.round(screen.ambient * 100) + '% fill')
  node('direct', hasSun || hasLamps, hasLamps ? shadows : 'Sunlight only')
  node('bounce', bounce, giNames[plan.compact ? 'compact' : plan.gi])
  flow.classList.toggle('baked', baked)
  const occlusion = screen.meshStrength ? 'Mesh AO' : screen.ssao ? 'SSAO' : screen.contacts ? 'Horizon AO' : ''
  write(
    'surface',
    [
      view === 1 ? 'Light without surface color' : 'Material response',
      screen.environment && 'Sky reflections',
      screen.materialAO && 'Material AO',
      occlusion && (screen.indirectAO ? occlusion + ' (indirect)' : occlusion),
    ]
      .filter(Boolean)
      .join(' + '),
  )
  write('output', viewName + ' view')
  write(
    'effects',
    [screen.fog && 'God rays', screen.bloom !== 'off' && 'Bloom', 'Tone mapping'].filter(Boolean).join(' · '),
  )
  const notes = []
  if (hasLamps && ranked)
    notes.push(
      (plan.direct.budget === 1
        ? 'One lamp gets a shadow map. The rest use '
        : plan.direct.budget + ' lamps get shadow maps. The rest use ') +
        (plan.direct.gridFallback ? 'the shared grid.' : 'voxel cones.'),
    )
  if (!bounce) notes.push('Bounce is off. No light reflects from one surface to another.')
  else if (baked) notes.push('The probes store lamp bounce. Moving the sun changes direct lighting only.')
  else if (plan.gi === 'patches')
    notes.push(
      'Visible surfaces share patches in world space. Moving lamps relight saved ray hits. The material normal sets the final bounce at each pixel.',
    )
  else if (plan.gi === 'image')
    notes.push('Image sweep stores bounce at camera-visible surfaces' + (margin ? ' and just beyond the frame.' : '.'))
  else if (plan.gi === 'sweep' || plan.gi === 'cones')
    notes.push('The GI grid estimates reflected light separately from the lamp shadows you see on surfaces.')
  else notes.push('This method reuses direct lighting to estimate what nearby surfaces reflect.')
  if (hasLamps && ranked && bounce && !plan.direct.gridFallback && ['surface', 'links', 'sh'].includes(plan.gi))
    notes.push('Here only mapped lamps feed the bounce.')
  if (screen.ambient) notes.push('Ambient fill goes straight to shading.')
  write('explanation', notes.join(' '))
  flow.querySelector('#flow-timing').hidden = !sample
  if (sample) {
    const { frame, gi, lamps, sun: map, draw } = sample
    write('frame', formatGpuTime(frame))
    write('giTime', !bounce && gi === null ? 'Off' : formatGpuTime(gi))
    write('lampTime', count ? formatGpuTime(lamps) : 'Off')
    write('lampShadowTime', count ? formatLampShadows(sample.lampShadows, plan.direct.method) : 'Off')
    write('sunTime', !hasSun && map === null ? 'Off' : formatGpuTime(map))
    write('drawTime', formatGpuTime(draw))
  }
}
