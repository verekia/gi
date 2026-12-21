import { harborLamps } from './harbor.js'
import { lanterns } from './citadel.js'
import { models, modelLightCount } from './models.js'

const anchors = {
  arcade: [
    [11.3, 6.1, 16],
    [23, 11.2, 17.7],
  ],
  wells: [
    [10, 6, 15.5],
    [22, 7.5, 17],
  ],
  room: [
    [11, 15, 14],
    [21, 11, 20],
  ],
}
export function defaultCount(name) {
  if (name === 'alpine-river') return models['alpine-river'].lamps.length
  if (name === 'harbor') return 24
  return name === 'citadel' ? 128 : models[name] ? modelLightCount : 2
}
export function sceneLamps(name) {
  if (name === 'harbor') return harborLamps()
  if (name === 'citadel') return lanterns()
  if (models[name]) return models[name].lamps.map(l => ({ ...l, position: l.position.slice() }))
  return anchors[name].map((p, i) => ({
    position: p.slice(),
    radius: i ? 1.05 : 1.15,
    power: 32,
    hex: i ? '#1d90ff' : '#ff6c22',
  }))
}
export function lampColor(lamp, strength = 100) {
  const power = lamp.power * (strength / 100)
  return lamp.hex.match(/[0-9a-f]{2}/gi).map(c => (parseInt(c, 16) / 255) ** 2.2 * power)
}
