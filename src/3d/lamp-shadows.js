export const clearanceSize = 160
export const modelShadowSize = 96
export const modelClearanceSize = 128

// Resolve old bookmarked combinations once, before the user edits either menu.
// All GI methods in a scene start with the same direct lighting.
export function lightingDefaults(scene, solver) {
  const city = scene === 'citadel'
  if (scene === 'harbor') return { gi: 'surface', direct: 'mesh' }
  if (solver === 'hybrid') return { gi: 'sweep', direct: 'mesh' }
  if (solver === 'split') return { gi: 'cones', direct: city ? 'budget' : 'mesh' }
  const imported = scene === 'sponza' || scene === 'bistro'
  const gi = imported && (!solver || solver === 'surface') ? 'cones' : solver || 'sweep'
  return { gi, direct: city ? 'grid' : 'mesh' }
}

export function directLighting(method, scene, budget = 64, adaptive = false) {
  if (!['native', 'budget', 'mesh', 'grid', 'off'].includes(method)) throw RangeError('Unknown direct lighting method')
  const budgeted = method === 'budget'
  if (budgeted && (!Number.isInteger(budget) || budget < 1 || budget > 256))
    throw RangeError('Invalid mesh shadow budget')
  const imported = scene === 'sponza' || scene === 'bistro'
  // Citadel uses cone fill. Elsewhere keep the normal material and
  // shadow the lower-ranked lamps with the shared visibility grid.
  const gridFallback = budgeted && scene !== 'citadel' && budget < 256
  return {
    gridFallback,
    method,
    separate: method !== 'native',
    shared: method === 'grid' || method === 'off',
    budgeted,
    budget: budgeted ? budget : 256,
    adaptive: budgeted && adaptive,
    blockerSize: method === 'off' ? 1 : method === 'grid' || gridFallback ? (imported ? modelShadowSize : 192) : 0,
  }
}

export function lightingPlan(scene, { solver, visibility = 'auto', budget, adaptive, surface, clearance }) {
  const compact = solver === 'compact' && scene === 'citadel'
  const preset = lightingDefaults(scene, solver === 'compact' ? 'surface' : solver)
  const gi = surface && preset.gi === 'cones' ? 'surface' : preset.gi
  const choice = visibility === 'auto' ? preset.direct : visibility
  if (choice === 'native') throw RangeError('Choose a separate direct lighting method')
  const direct = directLighting(choice === 'clearance' ? 'grid' : choice, scene, budget, adaptive)
  if (choice === 'clearance' || (clearance && choice === 'grid'))
    direct.blockerSize = scene === 'sponza' || scene === 'bistro' ? modelClearanceSize : clearanceSize
  // Cones can transport the remaining lamps in the bounce pass for free.
  // Other GI methods sample the same cone field as a separate direct input.
  const fused = gi === 'cones' || gi === 'surface'
  const fill = direct.budgeted && !direct.gridFallback && direct.budget < 256
  return {
    gi,
    compact,
    direct,
    independentFill: fill && !fused,
    output: fill && fused ? 'fill' : 'indirect',
  }
}
