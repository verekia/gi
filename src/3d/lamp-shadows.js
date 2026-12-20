export const modelShadowSize = 96

// Auto preserves published presets. Explicit choices take precedence over
// the solver name, including Split's automatic Citadel shadow budget.
export function lampShadows(solver, scene, choice = 'auto') {
  const city = scene === 'citadel'
  const imported = scene === 'sponza' || scene === 'bistro'
  let method = choice
  if (choice === 'auto') {
    if ((solver === 'links' && !imported) || (solver === 'sh' && city)) method = 'grid'
    else if (solver === 'split' && city) method = 'budget'
    else if (['hybrid', 'split', 'links', 'sh', 'apv'].includes(solver)) method = 'mesh'
    else method = 'native'
  }
  const shared = method === 'grid' || method === 'off'
  return {
    method,
    hybrid: method !== 'native',
    shared,
    budgeted: method === 'budget',
    blockerSize: method === 'off' ? 1 : method === 'grid' ? (imported ? modelShadowSize : 192) : 0,
  }
}
