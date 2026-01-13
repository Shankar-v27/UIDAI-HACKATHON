import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')

const src = path.resolve(projectRoot, '..', 'output', 'district_identity_intelligence_final.csv')
const dstDir = path.resolve(projectRoot, 'public', 'data')
const dst = path.resolve(dstDir, 'district_identity_intelligence_final.csv')

try {
  fs.mkdirSync(dstDir, { recursive: true })

  if (!fs.existsSync(src)) {
    console.error(`Missing source CSV: ${src}`)
    console.error('Run: python ../district_identity_intelligence.py (from repo root) to generate it.')
    process.exit(1)
  }

  fs.copyFileSync(src, dst)
  console.log(`Synced CSV -> ${dst}`)
} catch (e) {
  console.error('sync-data failed:', e)
  process.exit(1)
}
