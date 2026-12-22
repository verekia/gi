import { giIds, lampIds } from './methods.js'

export const clearanceSize = 160
export const modelShadowSize = 96
export const modelClearanceSize = 128

function imported(scene) {
  return scene === 'sponza' || scene === 'bistro' || scene === 'alpine-river'
}

export function supportsGI(scene, solver) {
  if (solver === 'patches') return true
  if (scene === 'harbor') return solver === 'surface'
  if (solver === 'compact') return scene === 'citadel'
  if (solver === 'surface') return !imported(scene)
  return giIds.includes(solver)
}

// Analytic shadows need a static level made of convex solids.
export function supportsLamps(scene, method) {
  return method !== 'analytic' || (scene !== 'harbor' && !imported(scene))
}

export function shadowBudget(scene) {
  if (scene === 'citadel') return 64
  if (scene === 'harbor') return 8
  return imported(scene) ? 4 : 1
}

// Resolve bookmarks and unavailable methods before planning any GPU work.
export function lightingDefaults(scene, solver) {
  if (scene === 'harbor') return { gi: solver === 'patches' ? solver : 'surface', direct: 'mesh' }
  if (solver === 'hybrid') return { gi: 'sweep', direct: 'mesh' }
  if (solver === 'split') return { gi: 'cones', direct: scene === 'citadel' ? 'budget' : 'mesh' }
  const fallback = imported(scene) || solver === 'compact' ? 'cones' : 'sweep'
  return {
    gi: supportsGI(scene, solver) ? solver : fallback,
    direct: scene === 'citadel' ? 'grid' : scene === 'alpine-river' ? 'clearance' : 'mesh',
  }
}

export function directLighting(method, scene, budget = shadowBudget(scene), adaptive = false) {
  if (!['native', 'budget', 'mesh', 'grid', 'analytic', 'off'].includes(method))
    throw RangeError('Unknown direct lighting method')
  const budgeted = method === 'budget'
  if (budgeted && (!Number.isInteger(budget) || budget < 1 || budget > 256))
    throw RangeError('Invalid mesh shadow budget')
  // Citadel uses cone fill. Elsewhere keep the normal material and
  // shadow the lower-ranked lamps with the shared visibility grid.
  const gridFallback = budgeted && scene !== 'citadel' && budget < 256
  return {
    gridFallback,
    method,
    separate: method !== 'native',
    shared: method === 'grid' || method === 'analytic' || method === 'off',
    analytic: method === 'analytic',
    budgeted,
    budget: budgeted ? budget : 256,
    adaptive: budgeted && adaptive,
    blockerSize:
      method === 'off' ? 1 : method === 'grid' || gridFallback ? (imported(scene) ? modelShadowSize : 192) : 0,
  }
}

export function lightingPlan(scene, { solver, visibility = 'auto', budget, adaptive, surface, clearance, indirectAO }) {
  const preset = lightingDefaults(scene, solver)
  const compact = preset.gi === 'compact'
  const useSurface = surface && preset.gi === 'cones' && supportsGI(scene, 'surface')
  const gi = compact || useSurface ? 'surface' : preset.gi
  if (visibility !== 'auto' && !lampIds.includes(visibility)) throw RangeError('Unknown lamp shadow method')
  const choice = visibility === 'auto' || !supportsLamps(scene, visibility) ? preset.direct : visibility
  const visibilityId = clearance && choice === 'grid' ? 'clearance' : choice
  const direct = directLighting(visibilityId === 'clearance' ? 'grid' : visibilityId, scene, budget, adaptive)
  if (visibilityId === 'clearance') direct.blockerSize = imported(scene) ? modelClearanceSize : clearanceSize
  // Cones can transport the remaining lamps in the bounce pass for free.
  // Other GI methods sample the same cone field as a separate direct input.
  // Selective AO needs an unmixed direct term. The surface cache already
  // stores bounce separately. Cones need an independent fill in this mode.
  const fused = (gi === 'cones' && !indirectAO) || gi === 'surface'
  const fill = direct.budgeted && !direct.gridFallback && direct.budget < 256
  return {
    scene,
    imported: imported(scene),
    visibility: visibilityId,
    gi,
    compact,
    direct,
    independentFill: fill && !fused,
    output: fill && fused ? 'fill' : 'indirect',
  }
}
