import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AppBar,
  Box,
  Chip,
  CircularProgress,
  Container,
  CssBaseline,
  Divider,
  FormControl,
  Grid,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Toolbar,
  Tooltip as MuiTooltip,
  Typography,
  Alert,
  Button,
} from '@mui/material'
import { ThemeProvider } from '@mui/material/styles'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Download, RefreshCw } from 'lucide-react'

import { theme } from './theme.js'
import KpiCard from './components/KpiCard.jsx'
import SectionCard from './components/SectionCard.jsx'
import { groupBy, loadDistrictCSV, mean, pct, uniqSorted } from './utils/data.js'

const RISK_LEVELS = ['Low', 'Medium', 'High']
const QUALITY_LEVELS = ['Low', 'Moderate', 'High']

const DRIVER_LABELS = {
  enrolment_dropoff: 'Enrolment drop-off (YoY decline)',
  update_participation_dropoff: 'Update participation deficit',
  biometric_ageing_risk: 'Biometric ageing pressure',
  migration_volatility_proxy: 'Update volatility (⚠ no address data)',
  gender_participation_gap: 'Participation gap (⚠ no gender data)',
}

const RISK_COLORS = {
  Low: '#10b981',
  Medium: '#f59e0b',
  High: '#ef4444',
}

function formatDrivers(raw) {
  if (!raw) return '—'
  const parts = String(raw)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!parts.length) return '—'

  return parts
    .map((p) => {
      const m = p.match(/^([a-zA-Z0-9_]+)\s*\((\d+)%\)$/)
      if (m) {
        const [, key, pct] = m
        const label = DRIVER_LABELS[key] || key
        return `${label} (${pct}%)`
      }
      return DRIVER_LABELS[p] || p
    })
    .join('; ')
}

function coverageBadges(coverageText) {
  const t = String(coverageText || '')
  const hasEnrol = t.includes('enrolment')
  const hasDemo = t.includes('demographic updates')
  const hasBio = t.includes('biometric updates')
  const missingGenderAddr = t.includes('gender/address')
  
  return {
    short: `Enrol ${hasEnrol ? '✓' : '✕'} • Demo ${hasDemo ? '✓' : '✕'} • Bio ${hasBio ? '✓' : '✕'} • Gender/Addr ${missingGenderAddr ? '✕' : '✓'}`,
    full: t || '—',
  }
}

function fmtNumber(x, digits = 2) {
  if (x == null || !Number.isFinite(x)) return '—'
  return x.toFixed(digits)
}

function fmtPct(x, digits = 1) {
  if (x == null || !Number.isFinite(x)) return '—'
  return `${x.toFixed(digits)}%`
}

function downloadCSV(data, filename) {
  if (!data.length) return
  
  const headers = Object.keys(data[0])
  const csvContent = [
    headers.join(','),
    ...data.map(row => 
      headers.map(h => {
        const val = row[h]
        const str = val == null ? '' : String(val)
        return str.includes(',') || str.includes('"') ? `"${str.replace(/"/g, '""')}"` : str
      }).join(',')
    )
  ].join('\n')
  
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  URL.revokeObjectURL(link.href)
}

export default function App() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const [year, setYear] = useState('All')
  const [stateName, setStateName] = useState('All')
  const [districtName, setDistrictName] = useState('All')
  const [riskLevel, setRiskLevel] = useState('All')

  const loadData = useCallback(() => {
    setLoading(true)
    setError(null)
    loadDistrictCSV()
      .then((r) => {
        setRows(r)
        console.log('Loaded', r.length, 'district-year records')
      })
      .catch((e) => {
        console.error('Load error:', e)
        setError(e.message || String(e))
      })
      .finally(() => {
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  const years = useMemo(() => uniqSorted(rows.map((r) => r.Year)).reverse(), [rows])
  const states = useMemo(() => uniqSorted(rows.map((r) => r.State)), [rows])

  const districtsForState = useMemo(() => {
    const base = stateName === 'All' ? rows : rows.filter((r) => r.State === stateName)
    return uniqSorted(base.map((r) => r.District))
  }, [rows, stateName])

  useEffect(() => {
    if (districtName === 'All' || stateName === 'All') return
    const ok = rows.some((r) => r.State === stateName && r.District === districtName)
    if (!ok) setDistrictName('All')
  }, [districtName, rows, stateName])

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (year !== 'All' && r.Year !== year) return false
      if (stateName !== 'All' && r.State !== stateName) return false
      if (districtName !== 'All' && r.District !== districtName) return false
      if (riskLevel !== 'All' && r['Risk Level'] !== riskLevel) return false
      return true
    })
  }, [rows, year, stateName, districtName, riskLevel])

  const kpis = useMemo(() => {
    const irs = filtered.map((r) => r['Inclusion Risk Score']).filter(Number.isFinite)
    const adqcs = filtered.map((r) => r['Aadhaar Data Quality Confidence Score']).filter(Number.isFinite)

    const highRiskCount = filtered.filter((r) => r['Risk Level'] === 'High').length
    const mediumRiskCount = filtered.filter((r) => r['Risk Level'] === 'Medium').length
    const lowRiskCount = filtered.filter((r) => r['Risk Level'] === 'Low').length
    
    const escalatingCount = filtered.filter((r) => 
      r['Forward Risk Flag']?.includes('escalate')
    ).length

    return {
      avgIrs: irs.length ? mean(irs) : null,
      avgAdqcs: adqcs.length ? mean(adqcs) : null,
      pctHighRisk: pct(highRiskCount, filtered.length),
      pctMediumRisk: pct(mediumRiskCount, filtered.length),
      pctLowRisk: pct(lowRiskCount, filtered.length),
      escalatingCount,
      nDistrictYears: filtered.length,
    }
  }, [filtered])

  const policyInsight = useMemo(() => {
    if (!filtered.length) return 'No records match the selected filters.'

    const avgIrs = kpis.avgIrs
    const avgAdqcs = kpis.avgAdqcs
    const highRisk = filtered.filter((r) => r['Risk Level'] === 'High').length

    const driverCounts = {}
    filtered.forEach((r) => {
      const raw = r['Top Risk Drivers']
      String(raw || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((p) => {
          const key = p.match(/^([a-zA-Z0-9_]+)/)?.[1]
          if (key) driverCounts[key] = (driverCounts[key] || 0) + 1
        })
    })
    
    const topDriver = Object.entries(driverCounts)
      .sort((a, b) => b[1] - a[1])[0]?.[0]
    const topDriverLabel = topDriver ? (DRIVER_LABELS[topDriver] || topDriver) : null

    const slicePhrase = 
      districtName !== 'All' ? `in ${districtName}, ${stateName}` :
      stateName !== 'All' ? `in ${stateName}` : 
      'nationally'
    
    const riskPhrase = 
      highRisk === 0 ? 'inclusion risk remains low' : 
      highRisk > filtered.length * 0.25 ? 'inclusion risk shows significant stress' :
      'inclusion risk shows pockets requiring attention'
    
    const qualityPhrase = 
      avgAdqcs == null ? 'data quality assessment unavailable' :
      avgAdqcs >= 67 ? 'data quality confidence remains high' : 
      avgAdqcs >= 34 ? 'data quality confidence is moderate' :
      'data quality confidence requires immediate intervention'
    
    const driverPhrase = topDriverLabel ? `, primarily driven by ${topDriverLabel.toLowerCase()}` : ''

    return `Analysis ${slicePhrase}: ${riskPhrase} while ${qualityPhrase}${driverPhrase}.`
  }, [filtered, stateName, districtName, kpis])

  const riskDist = useMemo(() => {
    const counts = { Low: 0, Medium: 0, High: 0 }
    filtered.forEach((r) => {
      const lvl = r['Risk Level']
      if (counts[lvl] !== undefined) counts[lvl] += 1
    })
    return RISK_LEVELS.map((k) => ({ 
      riskLevel: k, 
      count: counts[k],
      fill: RISK_COLORS[k]
    }))
  }, [filtered])

  const qualityDist = useMemo(() => {
    const counts = { Low: 0, Moderate: 0, High: 0 }
    filtered.forEach((r) => {
      const lvl = r['Data Quality Level']
      if (counts[lvl] !== undefined) counts[lvl] += 1
    })
    return QUALITY_LEVELS.map((k) => ({ 
      qualityLevel: k, 
      count: counts[k]
    }))
  }, [filtered])

  const trendByYear = useMemo(() => {
    const by = groupBy(rows, (r) => r.Year)
    const out = []
    
    by.forEach((rs, y) => {
      const filtered = rs.filter((r) => {
        if (stateName !== 'All' && r.State !== stateName) return false
        if (districtName !== 'All' && r.District !== districtName) return false
        return true
      })
      
      const irs = filtered.map(r => r['Inclusion Risk Score']).filter(Number.isFinite)
      const adqcs = filtered.map(r => r['Aadhaar Data Quality Confidence Score']).filter(Number.isFinite)
      
      out.push({
        year: y,
        avgIrs: irs.length ? mean(irs) : null,
        avgAdqcs: adqcs.length ? mean(adqcs) : null,
        count: filtered.length,
      })
    })
    
    return out
      .filter((d) => d.year != null)
      .sort((a, b) => Number(a.year) - Number(b.year))
  }, [rows, stateName, districtName])

  const topDistricts = useMemo(() => {
    const base = rows.filter((r) => {
      if (year !== 'All' && r.Year !== year) return false
      if (stateName !== 'All' && r.State !== stateName) return false
      if (riskLevel !== 'All' && r['Risk Level'] !== riskLevel) return false
      return true
    })

    const map = new Map()
    base.forEach((r) => {
      const k = `${r.State}::${r.District}`
      const v = r['Inclusion Risk Score']
      if (!Number.isFinite(v)) return
      
      if (!map.has(k)) {
        map.set(k, { state: r.State, district: r.District, sum: 0, n: 0 })
      }
      const obj = map.get(k)
      obj.sum += v
      obj.n += 1
    })
    
    return Array.from(map.values())
      .filter((d) => d.n > 0)
      .map((d) => ({ 
        state: d.state,
        district: d.district, 
        avgIrs: d.sum / d.n,
        label: `${d.district}, ${d.state}`
      }))
      .sort((a, b) => b.avgIrs - a.avgIrs)
      .slice(0, 15)
  }, [rows, year, stateName, riskLevel])

  const scatter = useMemo(() => {
    return filtered
      .filter((r) => 
        Number.isFinite(r['Inclusion Risk Score']) && 
        Number.isFinite(r['Aadhaar Data Quality Confidence Score'])
      )
      .map((r) => ({
        x: r['Inclusion Risk Score'],
        y: r['Aadhaar Data Quality Confidence Score'],
        state: r.State,
        district: r.District,
        year: r.Year,
        riskLevel: r['Risk Level'],
      }))
  }, [filtered])

  const topTable = useMemo(() => {
    return [...filtered]
      .sort((a, b) => (b['Inclusion Risk Score'] ?? -1) - (a['Inclusion Risk Score'] ?? -1))
      .slice(0, 20)
  }, [filtered])

  const handleExport = useCallback(() => {
    downloadCSV(filtered, `district_intelligence_${Date.now()}.csv`)
  }, [filtered])

  const clearFilters = useCallback(() => {
    setYear('All')
    setStateName('All')
    setDistrictName('All')
    setRiskLevel('All')
  }, [])

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <AppBar position="sticky" color="default" elevation={1}>
        <Toolbar>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="h6" sx={{ fontWeight: 800, color: 'primary.main' }}>
              India Identity Intelligence Platform
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Early-warning signals from enrolment–update dynamics • Privacy-safe aggregated analytics
            </Typography>
          </Box>
          <Stack direction="row" spacing={1}>
            <Chip 
              label="UIDAI Hackathon MVP" 
              color="primary" 
              variant="outlined" 
              size="small"
            />
            <Chip
              label="Rule-based • No ML"
              color="secondary"
              variant="outlined"
              size="small"
            />
          </Stack>
        </Toolbar>
      </AppBar>

      <Container maxWidth="xl" sx={{ py: 3 }}>
        {loading ? (
          <Stack alignItems="center" justifyContent="center" sx={{ py: 8 }} spacing={2}>
            <CircularProgress size={48} />
            <Typography variant="body1" color="text.secondary">
              Loading district intelligence dataset…
            </Typography>
          </Stack>
        ) : error ? (
          <Alert 
            severity="error" 
            action={
              <Button color="inherit" size="small" onClick={loadData} startIcon={<RefreshCw size={16} />}>
                Retry
              </Button>
            }
          >
            <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>Data Load Error</Typography>
            <Typography variant="body2">{error}</Typography>
            <Typography variant="caption" sx={{ mt: 1, display: 'block' }}>
              Ensure district_identity_intelligence_final.csv is in public/data/
            </Typography>
          </Alert>
        ) : (
          <Stack spacing={3}>
            {/* Policy Insight */}
            <SectionCard title="Executive Summary" subtitle="Automated interpretation of current data slice">
              <Alert severity="info" icon={false}>
                <Typography variant="body1" sx={{ fontWeight: 600 }}>
                  {policyInsight}
                </Typography>
              </Alert>
            </SectionCard>

            {/* Filters */}
            <SectionCard
              title="Filters & KPIs"
              subtitle="Slice the dataset and view key metrics"
              right={
                <Stack direction="row" spacing={1}>
                  <Button 
                    size="small" 
                    variant="outlined" 
                    onClick={clearFilters}
                    startIcon={<RefreshCw size={16} />}
                  >
                    Clear
                  </Button>
                  <Button 
                    size="small" 
                    variant="contained" 
                    onClick={handleExport}
                    startIcon={<Download size={16} />}
                  >
                    Export CSV
                  </Button>
                </Stack>
              }
            >
              <Stack spacing={2.5}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} flexWrap="wrap">
                  <FormControl size="small" sx={{ minWidth: 140 }}>
                    <InputLabel>Year</InputLabel>
                    <Select value={year} label="Year" onChange={(e) => setYear(e.target.value)}>
                      <MenuItem value="All">All Years</MenuItem>
                      {years.map((y) => (
                        <MenuItem key={y} value={y}>{y}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>

                  <FormControl size="small" sx={{ minWidth: 200 }}>
                    <InputLabel>State</InputLabel>
                    <Select value={stateName} label="State" onChange={(e) => setStateName(e.target.value)}>
                      <MenuItem value="All">All States</MenuItem>
                      {states.map((s) => (
                        <MenuItem key={s} value={s}>{s}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>

                  <FormControl size="small" sx={{ minWidth: 220 }}>
                    <InputLabel>District</InputLabel>
                    <Select value={districtName} label="District" onChange={(e) => setDistrictName(e.target.value)}>
                      <MenuItem value="All">All Districts</MenuItem>
                      {districtsForState.map((d) => (
                        <MenuItem key={d} value={d}>{d}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>

                  <FormControl size="small" sx={{ minWidth: 180 }}>
                    <InputLabel>Risk Level</InputLabel>
                    <Select value={riskLevel} label="Risk Level" onChange={(e) => setRiskLevel(e.target.value)}>
                      <MenuItem value="All">All Levels</MenuItem>
                      {RISK_LEVELS.map((l) => (
                        <MenuItem key={l} value={l}>
                          <Chip label={l} size="small" sx={{ bgcolor: RISK_COLORS[l], color: 'white', fontWeight: 600 }} />
                        </MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                </Stack>

                <Grid container spacing={2}>
                  <Grid item xs={12} sm={6} md={3}>
                    <KpiCard 
                      title="Avg Inclusion Risk Score" 
                      value={fmtNumber(kpis.avgIrs, 1)} 
                      subtitle="0–100 scale (higher = worse)"
                      color={kpis.avgIrs > 66 ? 'error' : kpis.avgIrs > 33 ? 'warning' : 'success'}
                    />
                  </Grid>
                  <Grid item xs={12} sm={6} md={3}>
                    <KpiCard 
                      title="Avg Data Quality Score" 
                      value={fmtNumber(kpis.avgAdqcs, 1)} 
                      subtitle="0–100 scale (higher = better)"
                      color={kpis.avgAdqcs < 34 ? 'error' : kpis.avgAdqcs < 67 ? 'warning' : 'success'}
                    />
                  </Grid>
                  <Grid item xs={12} sm={6} md={3}>
                    <KpiCard 
                      title="High Risk Districts" 
                      value={`${fmtPct(kpis.pctHighRisk, 0)}`}
                      subtitle={`${kpis.escalatingCount} escalating`}
                      color="error"
                    />
                  </Grid>
                  <Grid item xs={12} sm={6} md={3}>
                    <KpiCard 
                      title="Total Records" 
                      value={String(kpis.nDistrictYears)} 
                      subtitle="District-year observations"
                      color="info"
                    />
                  </Grid>
                </Grid>
              </Stack>
            </SectionCard>

            {/* Charts Grid */}
            <Grid container spacing={2.5}>
              <Grid item xs={12} lg={6}>
                <SectionCard title="Risk Level Distribution" subtitle="Count by risk category in selected slice">
                  <Box sx={{ height: 300 }}>
                    <ResponsiveContainer>
                      <BarChart data={riskDist}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="riskLevel" />
                        <YAxis allowDecimals={false} />
                        <Tooltip 
                          contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb' }}
                          cursor={{ fill: 'rgba(0,0,0,0.05)' }}
                        />
                        <Bar dataKey="count" name="District-Years" radius={[8, 8, 0, 0]}>
                          {riskDist.map((entry, index) => (
                            <Bar key={`cell-${index}`} dataKey="count" fill={entry.fill} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </Box>
                </SectionCard>
              </Grid>

              <Grid item xs={12} lg={6}>
                <SectionCard title="Quality Level Distribution" subtitle="Data quality confidence breakdown">
                  <Box sx={{ height: 300 }}>
                    <ResponsiveContainer>
                      <BarChart data={qualityDist}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="qualityLevel" />
                        <YAxis allowDecimals={false} />
                        <Tooltip 
                          contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb' }}
                          cursor={{ fill: 'rgba(0,0,0,0.05)' }}
                        />
                        <Bar dataKey="count" name="District-Years" fill="#0b7285" radius={[8, 8, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </Box>
                </SectionCard>
              </Grid>

              <Grid item xs={12}>
                <SectionCard
                  title={
                    districtName !== 'All' ? `Trend: ${districtName}, ${stateName}` :
                    stateName !== 'All' ? `Trend: ${stateName}` :
                    'National Trend'
                  }
                  subtitle="Average scores over time (current filters applied)"
                >
                  <Box sx={{ height: 320 }}>
                    <ResponsiveContainer>
                      <LineChart data={trendByYear}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis dataKey="year" />
                        <YAxis yAxisId="left" domain={[0, 100]} label={{ value: 'IRS', angle: -90, position: 'insideLeft' }} />
                        <YAxis yAxisId="right" orientation="right" domain={[0, 100]} label={{ value: 'ADQCS', angle: 90, position: 'insideRight' }} />
                        <Tooltip 
                          contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb' }}
                          formatter={(val) => fmtNumber(val, 1)}
                        />
                        <Legend />
                        <Line 
                          yAxisId="left" 
                          type="monotone" 
                          dataKey="avgIrs" 
                          name="Avg Inclusion Risk" 
                          stroke="#ef4444" 
                          strokeWidth={3} 
                          dot={{ r: 4 }}
                        />
                        <Line 
                          yAxisId="right" 
                          type="monotone" 
                          dataKey="avgAdqcs" 
                          name="Avg Data Quality" 
                          stroke="#0b7285" 
                          strokeWidth={3} 
                          dot={{ r: 4 }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </Box>
                </SectionCard>
              </Grid>

              <Grid item xs={12}>
                <SectionCard
                  title="Highest Risk Districts"
                  subtitle="Top 15 by average inclusion risk score (excludes district filter)"
                >
                  <Box sx={{ height: 380 }}>
                    <ResponsiveContainer>
                      <BarChart data={topDistricts} layout="vertical" margin={{ left: 160, right: 20 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis type="number" domain={[0, 100]} />
                        <YAxis type="category" dataKey="label" width={150} style={{ fontSize: 12 }} />
                        <Tooltip 
                          contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb' }}
                          formatter={(val) => fmtNumber(val, 1)}
                        />
                        <Bar dataKey="avgIrs" name="Avg IRS" fill="#ef4444" radius={[0, 8, 8, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </Box>
                </SectionCard>
              </Grid>

              <Grid item xs={12}>
                <SectionCard 
                  title="Risk vs Quality Relationship" 
                  subtitle="Scatter plot showing structural relationship between scores"
                >
                  <Box sx={{ height: 380 }}>
                    <ResponsiveContainer>
                      <ScatterChart margin={{ top: 20, right: 20, bottom: 20, left: 20 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                        <XAxis 
                          type="number" 
                          dataKey="x" 
                          name="Inclusion Risk Score" 
                          domain={[0, 100]}
                          label={{ value: 'Inclusion Risk Score →', position: 'bottom' }}
                        />
                        <YAxis 
                          type="number" 
                          dataKey="y" 
                          name="Data Quality Score" 
                          domain={[0, 100]}
                          label={{ value: '← Data Quality Score', angle: -90, position: 'insideLeft' }}
                        />
                        <Tooltip
                          cursor={{ strokeDasharray: '3 3' }}
                          content={({ active, payload }) => {
                            if (!active || !payload?.length) return null
                            const p = payload[0].payload
                            return (
                              <Box sx={{ 
                                p: 1.5, 
                                bgcolor: 'white', 
                                border: '1px solid #e5e7eb', 
                                borderRadius: 1,
                                boxShadow: 2 
                              }}>
                                <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>
                                  {p.district}, {p.state}
                                </Typography>
                                <Typography variant="body2">Year: {p.year}</Typography>
                                <Typography variant="body2">IRS: {fmtNumber(p.x, 1)}</Typography>
                                <Typography variant="body2">ADQCS: {fmtNumber(p.y, 1)}</Typography>
                                <Chip 
                                  label={p.riskLevel} 
                                  size="small" 
                                  sx={{ 
                                    mt: 0.5,
                                    bgcolor: RISK_COLORS[p.riskLevel], 
                                    color: 'white',
                                    fontWeight: 600
                                  }} 
                                />
                              </Box>
                            )
                          }}
                        />
                        <Scatter data={scatter} fill="#0f3d91" opacity={0.6} />
                      </ScatterChart>
                    </ResponsiveContainer>
                  </Box>
                </SectionCard>
              </Grid>
            </Grid>

            {/* Detailed Table */}
            <SectionCard 
              title="Detailed District Records" 
              subtitle="Top 20 highest-risk district-years in current slice"
            >
              <Box sx={{ overflowX: 'auto' }}>
                <Box component="table" sx={{ 
                  width: '100%', 
                  borderCollapse: 'collapse',
                  '& th': {
                    textAlign: 'left',
                    fontSize: 11,
                    fontWeight: 700,
                    color: '#374151',
                    borderBottom: '1px solid #e5e7eb',
                    px: 1,
                    py: 1,
                    whiteSpace: 'nowrap',
                    backgroundColor: '#f9fafb',
                  },
                  '& td': {
                    fontSize: 12,
                    borderBottom: '1px solid #f1f5f9',
                    px: 1,
                    py: 0.75,
                    whiteSpace: 'nowrap',
                  },
                  '& tr:hover': {
                    backgroundColor: '#f8fafc',
                  }
                }}>
                  <thead>
                    <tr>
                      <th>State</th>
                      <th>District</th>
                      <th>Year</th>
                      <th>Risk Score</th>
                      <th>Risk Level</th>
                      <th>Top Drivers</th>
                      <th>Quality Score</th>
                      <th>Quality Level</th>
                      <th>Forward Risk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topTable.map((r, i) => (
                      <tr key={`${r.State}-${r.District}-${r.Year}-${i}`}>
                        <td>{r.State}</td>
                        <td>{r.District}</td>
                        <td>{r.Year}</td>
                        <td>{fmtNumber(r['Inclusion Risk Score'], 1)}</td>
                        <td>
                          <Chip
                            size="small"
                            label={r['Risk Level']}
                            sx={{
                              bgcolor: RISK_COLORS[r['Risk Level']],
                              color: 'white',
                              fontWeight: 600,
                            }}
                          />
                        </td>
                        <td>
                          <MuiTooltip 
                            title={r['Risk Driver Coverage Note'] || 'No additional context available'}
                            arrow
                            placement="top"
                          >
                            <Typography variant="body2" noWrap sx={{ maxWidth: 240, cursor: 'help' }}>
                              {formatDrivers(r['Top Risk Drivers'])}
                            </Typography>
                          </MuiTooltip>
                        </td>
                        <td>{fmtNumber(r['Aadhaar Data Quality Confidence Score'], 1)}</td>
                        <td>{r['Data Quality Level']}</td>
                        <td>{r['Forward Risk Flag'] || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </Box>
              </Box>
            </SectionCard>
          </Stack>
        )}
      </Container>
    </ThemeProvider>
  )
}
