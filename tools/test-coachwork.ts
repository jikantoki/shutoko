import assert from 'node:assert/strict'
import { buildCarModel, buildTrafficModel } from '../apps/client/src/game/vehicles/CarFactory.ts'

for (const model of ['kei', 'coupe', 'sedan', 'minivan'] as const) {
  const car = buildCarModel(model)
  const traffic = buildTrafficModel(model)
  assert.equal(buildCarModel(model), car)
  assert.equal(buildTrafficModel(model), traffic)
  assert.deepEqual(car.wheelCenters, traffic.wheelCenters)
  assert.equal(car.width, traffic.width)
  assert.equal(car.length, traffic.length)
  assert.equal(car.wheelRadius, traffic.wheelRadius)
  assert.ok(traffic.body.attributes.position.count <= 2200 * 3)
  let triangles = 0
  for (const key of ['body','glass','rearGlass','heads','lights','indicatorsL','indicatorsR','fog','reverse','wheel','rearWheel'] as const) {
    const g = car[key]
    const vertices = g.attributes.position.count
    assert.ok(vertices > 0)
    for (const a of Object.values(g.attributes)) {
      assert.equal(a.count, vertices)
      assert.ok(a.array.every(Number.isFinite), model + ' ' + key)
    }
    const wheel = key === 'wheel' || key === 'rearWheel'
    if (!wheel && !['body','glass','rearGlass'].includes(key)) assert.ok(g.attributes.smoke)
    triangles += (g.index?.count ?? vertices) * (wheel ? 2 : 1) / 3
  }
  assert.ok(triangles < 20000 && Number.isInteger(triangles))
  car.indicatorsL.computeBoundingBox()
  car.indicatorsR.computeBoundingBox()
  assert.ok(car.indicatorsL.boundingBox!.max.z < 0 && car.indicatorsR.boundingBox!.min.z > 0)
  console.log(model, triangles, 'triangles including wheels')
}
