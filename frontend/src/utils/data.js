import Papa from 'papaparse'

const NUMERIC_COLS = new Set([
  'Year',
  'Inclusion Risk Score',
  'Aadhaar Data Quality Confidence Score',
])

export async function loadDistrictCSV(path = '/data/district_identity_intelligence_final.csv') {
  const res = await fetch(path, { cache: 'no-store' })
  if (!res.ok) {
    throw new Error(`Failed to load CSV: ${path} (${res.status})`)
  }
  const text = await res.text()

  const parsed = Papa.parse(text, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
  })

  if (parsed.errors?.length) {
    const e = parsed.errors[0]
    throw new Error(`CSV parse error: ${e.message || 'unknown error'}`)
  }

  const rows = (parsed.data || []).map((r) => {
    const out = { ...r }
    for (const k of Object.keys(out)) {
      if (NUMERIC_COLS.has(k)) {
        const v = out[k]
        const n = v === null || v === undefined || v === '' ? NaN : Number(v)
        out[k] = Number.isFinite(n) ? n : null
      }
    }
    return out
  })

  return rows
}

export function uniqSorted(values) {
  const s = new Set(values.filter((v) => v !== null && v !== undefined && v !== ''))
  return Array.from(s).sort((a, b) => String(a).localeCompare(String(b)))
}

export function groupBy(rows, keyFn) {
  const m = new Map()
  for (const r of rows) {
    const k = keyFn(r)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return m
}

export function mean(values) {
  const v = values.filter((x) => Number.isFinite(x))
  if (!v.length) return null
  return v.reduce((a, b) => a + b, 0) / v.length
}

export function pct(numer, denom) {
  if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom === 0) return null
  return (numer / denom) * 100
}
