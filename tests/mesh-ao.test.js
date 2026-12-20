import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { layout, coordinates } from '../src/3d/mesh-ao.js'
import { buildScene } from '../src/3d/scene.js'

for (const name of ['citadel', 'arcade', 'room', 'wells']) {
  test(name + ' has a current mesh AO map shared by both solver grids', () => {
    const { mesh, extent } = buildScene(name, 32)
    const atlas = layout(mesh, extent)
    assert.equal(layout(buildScene(name, 16).mesh, extent).file, atlas.file)
    const { width, height, islands, file } = atlas
    const path = new URL('../public/ao/' + file, import.meta.url)
    const png = readFileSync(path)
    assert.equal(png.readUInt32BE(16), width)
    assert.equal(png.readUInt32BE(20), height)
    // The offline baker writes unfiltered grayscale rows and one IDAT.
    assert.equal(png.toString('ascii', 37, 41), 'IDAT')
    const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
    assert.equal(rows.length, (width + 1) * height)
    const uv = coordinates(atlas)
    assert.equal(uv.length, (mesh.length / 9) * 2)
    const used = new Uint8Array(width * height)
    let shaded = 0,
      open = 0
    for (const { i, x, y, w, h } of islands) {
      assert.ok(x + w <= width && y + h <= height)
      for (let j = 0; j < 6; j++) {
        const k = (i / 54) * 12 + j * 2
        const s = uv[k] * width - x,
          t = uv[k + 1] * height - y
        assert.ok(s >= 0.499 && s <= w - 0.499 && t >= 0.499 && t <= h - 0.499)
      }
      for (let v = y; v < y + h; v++)
        for (let u = x; u < x + w; u++) {
          assert.equal(used[u + v * width]++, 0)
          const value = rows[v * (width + 1) + 1 + u]
          if (value < 192) shaded++
          if (value === 255) open++
        }
    }
    assert.ok(shaded > 0 && open > 0)
  })
}
