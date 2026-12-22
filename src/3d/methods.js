// Display order, URL keys and labels are shared by the menus, guide,
// comparison tables and measurement suites. No timing data drives routing.
export const giNames = {
  sweep: 'Sweep RC',
  cones: 'Voxel cones',
  sh: 'Live SH probes',
  apv: 'Baked APV',
  links: 'Surface links',
  image: 'Image sweep',
  surface: 'Surface cache',
  compact: 'Compact GI',
  patches: 'Surface Patches',
}

export const lampNames = {
  mesh: 'Mesh maps',
  budget: 'Ranked maps',
  grid: 'Shared grid',
  clearance: 'Clearance shadows',
  analytic: 'Analytic shadows',
  off: 'Unshadowed',
}

export const giIds = Object.keys(giNames)
export const lampIds = Object.keys(lampNames)
