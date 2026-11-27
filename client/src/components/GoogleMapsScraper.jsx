import { useState, useEffect, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { MagnifyingGlass, Trash, Check, ArrowClockwise, DownloadSimple, FileCsv } from '@phosphor-icons/react'
import LeadQualification, { matchesQualification } from './LeadQualification'
import { canI } from '../permissions'
import { getCurrentProjectId, addLeadsToCampaign, getViews, createView, scrapeGmaps, getGmapsJobs, getGmapsJob, deleteGmapsJob, importGmapsJob, downloadGmapsCSV } from '../api'

const PRESET_LOCATIONS = [
  { name: 'United Kingdom', geo: '51.5074,-0.1278', zoom: 6, lang: 'en' },
  { name: 'London, UK', geo: '51.5074,-0.1278', zoom: 12, lang: 'en' },
  { name: 'Manchester, UK', geo: '53.4808,-2.2426', zoom: 12, lang: 'en' },
  { name: 'Birmingham, UK', geo: '52.4862,-1.8904', zoom: 12, lang: 'en' },
  { name: 'Edinburgh, UK', geo: '55.9533,-3.1883', zoom: 12, lang: 'en' },
  { name: 'New York, USA', geo: '40.7128,-74.0060', zoom: 12, lang: 'en' },
  { name: 'Los Angeles, USA', geo: '34.0522,-118.2437', zoom: 12, lang: 'en' },
  { name: 'Berlin, Germany', geo: '52.5200,13.4050', zoom: 12, lang: 'de' },
  { name: 'Munich, Germany', geo: '48.1351,11.5820', zoom: 12, lang: 'de' },
  { name: 'Paris, France', geo: '48.8566,2.3522', zoom: 12, lang: 'fr' },
  { name: 'Dubai, UAE', geo: '25.2048,55.2708', zoom: 12, lang: 'en' },
  { name: 'Cairo, Egypt', geo: '30.0444,31.2357', zoom: 12, lang: 'ar' },
  { name: 'Alexandria, Egypt', geo: '31.2001,29.9187', zoom: 12, lang: 'ar' },
  { name: 'Istanbul, Turkey', geo: '41.0082,28.9784', zoom: 12, lang: 'tr' },
  { name: 'Riyadh, Saudi Arabia', geo: '24.7136,46.6753', zoom: 12, lang: 'ar' },
  { name: 'Jeddah, Saudi Arabia', geo: '21.4858,39.1925', zoom: 12, lang: 'ar' },
  { name: 'Toronto, Canada', geo: '43.6532,-79.3832', zoom: 12, lang: 'en' },
  { name: 'Sydney, Australia', geo: '-33.8688,151.2093', zoom: 12, lang: 'en' },
  { name: 'No Location (Auto)', geo: '', zoom: 0, lang: 'en' },
]

const QUICK_KEYWORDS = [
  'restaurants', 'dentists', 'gyms', 'hotels', 'cafes', 'bakeries',
  'beauty salons', 'auto repair', 'plumbers', 'electricians',
  'lawyers', 'real estate agents', 'fitness centers', 'spas',
]

const field = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100'
const smallField = 'h-8 max-w-full rounded-lg border border-zinc-300 bg-white px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200'

function readSearches(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]') } catch { return [] }
}

export default function GoogleMapsScraper({ showToast, refresh, goView, campaigns = [] }) {
  const storageKey = `maps-searches:${getCurrentProjectId()}`
  const [searches, setSearches] = useState(() => readSearches(storageKey))
  const [location, setLocation] = useState('')
  const [qualification, setQualification] = useState('')
  const [resultStatus, setResultStatus] = useState('')
  const [campaignId, setCampaignId] = useState('')
  const [views, setViews] = useState([])
  const [viewName, setViewName] = useState('')
  const canAddToCampaign = canI('campaigns.edit')
  const [jobName, setJobName] = useState('')
  const [keywords, setKeywords] = useState('')
  const [geoInput, setGeoInput] = useState('')
  const [zoom, setZoom] = useState(12)
  const [depth, setDepth] = useState(10)
  const [lang, setLang] = useState('en')
  const [scraping, setScraping] = useState(false)
  const [jobs, setJobs] = useState([])
  const [selectedJob, setSelectedJob] = useState(null)
  const [jobDetail, setJobDetail] = useState(null)
  const [selectedResults, setSelectedResults] = useState(new Set())
  const [importing, setImporting] = useState(false)
  const [checkWA, setCheckWA] = useState(false)
  const [autoImport, setAutoImport] = useState(false)
  const initialJobs = useRef(true)
  const activeJob = useRef(selectedJob)
  activeJob.current = selectedJob

  const loadJobs = useCallback(async () => {
    try {
      const data = await getGmapsJobs()
      setJobs(data)
      if (initialJobs.current) {
        initialJobs.current = false
        const active = data.find(job => job.status === 'running' || job.status === 'pending')
        if (active) { setSelectedJob(active.id); setJobDetail(active) }
      }
    } catch {}
  }, [])

  useEffect(() => { loadJobs(); getViews('contact').then(setViews).catch(() => {}) }, [loadJobs])

  const saveSearch = (item, saved) => {
    const id = JSON.stringify(item)
    const next = [{ ...item, id, saved: saved ?? searches.find(search => search.id === id)?.saved ?? false },
      ...searches.filter(search => search.id !== id)]
    const retained = [...next.filter(search => search.saved), ...next.filter(search => !search.saved).slice(0, 6)]
    setSearches(retained)
    try { localStorage.setItem(storageKey, JSON.stringify(retained)) } catch {}
  }
  const searchValues = () => ({ keywords: keywords.trim(), location: location.trim(), geo: geoInput, zoom, depth, lang })
  const reuseSearch = (id) => {
    const previous = searches.find(search => search.id === id)
    if (!previous) return
    setKeywords(previous.keywords); setLocation(previous.location); setGeoInput(previous.geo)
    setZoom(previous.zoom); setDepth(previous.depth); setLang(previous.lang)
  }
  const saveQualificationView = async event => {
    event.preventDefault()
    if (!viewName.trim() || !qualification) return
    try {
      await createView({ entity: 'contact', name: viewName.trim(), filters: { qualification } })
      setViews(await getViews('contact'))
      setViewName('')
      showToast('Qualification view saved.')
    } catch (err) { showToast(err.message, true) }
  }

  useEffect(() => {
    if (!selectedJob) return
    let active = true
    let timer
    const poll = async () => {
      try {
        const detail = await getGmapsJob(selectedJob)
        if (!active) return
        setJobDetail(detail)
        const waitingForImport = detail.options?.autoImport && detail.result_count > 0 && !detail.imported && !detail.import_error
        if (detail.status === 'failed' || detail.status === 'no_results' || (detail.status === 'completed' && !waitingForImport)) {
          loadJobs()
          if (detail.imported && refresh) refresh()
          return
        }
      } catch (err) {
        if (!active) return
        if (err.message === 'Job not found') { setJobDetail(null); setSelectedJob(null); return }
      }
      if (active) timer = setTimeout(poll, 2000)
    }
    poll()
    return () => { active = false; clearTimeout(timer) }

  }, [selectedJob, loadJobs])

  const startSearch = async (data) => {
    setScraping(true)
    try {
      const res = await scrapeGmaps(data)
      setSelectedResults(new Set())
      setResultStatus('')
      setSelectedJob(res.job_id)
      setJobDetail({ id: res.job_id, status: 'pending', name: data.name, queries: data.queries })
      loadJobs()
      return true
    } catch (err) {
      showToast(err.message || 'Could not start the search.', true)
      return false
    } finally {
      setScraping(false)
    }
  }

  const handleScrape = async (event) => {
    event.preventDefault()
    const item = searchValues()
    const terms = item.keywords.split('\n').map(q => q.trim()).filter(Boolean)
    if (!terms.length || (!item.location && !item.geo.trim())) {
      showToast('Enter a business type and a location.', true)
      return
    }
    const queries = terms.map(term => [term, item.location].filter(Boolean).join(' in '))
    const started = await startSearch({
      name: jobName.trim() || queries[0], queries, depth, lang, geo: geoInput.trim(), zoom,
      autoImport, checkWhatsApp: autoImport && checkWA,
    })
    if (started) saveSearch(item)
  }

  const retryFailed = () => {
    const { depth, lang, geo, zoom, autoImport, checkWhatsApp } = jobDetail.options || {}
    return startSearch({
      name: `Retry · ${jobDetail.name}`,
      queries: jobDetail.query_errors.map(error => error.query),
      depth, lang, geo, zoom, autoImport, checkWhatsApp,
    })
  }

  const handleDownload = async (id) => {
    try {
      await downloadGmapsCSV(id)
      showToast('CSV downloaded.')
    } catch (err) {
      showToast(err.message || 'Failed to download.', true)
    }
  }

  const handleDelete = async (id) => {
    try {
      await deleteGmapsJob(id)
      if (selectedJob === id) { setSelectedJob(null); setJobDetail(null) }
      showToast('Job deleted.')
      loadJobs()
    } catch (err) {
      showToast(err.message || 'Failed to delete.', true)
    }
  }

  const handleImport = async () => {
    if (!jobDetail || !jobDetail.results?.length) return
    const projectId = getCurrentProjectId()
    setImporting(true)
    try {
      const indices = selectedResults.size > 0 ? [...selectedResults] : visibleResults.map(row => row.index)
      if (!indices.length) return
      const res = await importGmapsJob(selectedJob, { skipDupes: true, selectedIndices: indices, checkWhatsApp: checkWA })
      if (getCurrentProjectId() !== projectId) return
      let msg = `Imported ${res.added} leads (${res.skipped} skipped).`
      if (res.waResults) {
        const notWA = res.waResults.filter(r => !r.exists).length
        if (notWA > 0) msg += ` ${notWA} not on WhatsApp.`
      }
      if (campaignId && res.lead_ids?.length) {
        try {
          const result = await addLeadsToCampaign(campaignId, res.lead_ids)
          msg += ` ${result.added || 0} added to the campaign.`
        } catch (err) {
          showToast(`${msg} Campaign update failed: ${err.message}`, true)
          msg = ''
        }
      }
      if (msg) showToast(msg)
      if (refresh) refresh()
      if (activeJob.current === selectedJob) {
        const detail = await getGmapsJob(selectedJob)
        if (activeJob.current === selectedJob) { setSelectedResults(new Set()); setJobDetail(detail) }
      }
      loadJobs()
    } catch (err) {
      showToast(err.message || 'Failed to import.', true)
    } finally {
      setImporting(false)
    }
  }

  const toggleResult = (idx) => {
    const next = new Set(selectedResults)
    if (next.has(idx)) next.delete(idx)
    else next.add(idx)
    setSelectedResults(next)
  }

  const results = jobDetail?.results || []
  const visibleResults = results.map((result, index) => ({ result, index })).filter(({ result }) =>
    matchesQualification(qualification, result) &&
    (!resultStatus || (resultStatus === 'existing' ? result.existing : !result.existing)))
  const allSelected = visibleResults.length > 0 && visibleResults.every(({ index }) => selectedResults.has(index))
  const toggleAllResults = () => {
    setSelectedResults(allSelected ? new Set() : new Set(visibleResults.map(({ index }) => index)))
  }

  return (
    <div className="max-w-[1400px] mx-auto">
      <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 mb-1">Find Businesses</h1>
      <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-6">Search Google Maps by keywords and import businesses as leads.</p>

      {selectedJob && jobDetail && (
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 overflow-hidden mb-6">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 dark:border-zinc-800">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {jobDetail.name || jobDetail.queries?.[0] || 'Scrape Results'}
              </h2>
              <p className="text-[11px] text-zinc-400 dark:text-zinc-500 mt-0.5">
                {jobDetail.status === 'pending' && 'Queued — runs after the jobs ahead of it.'}
                {jobDetail.status === 'running' && (
                  <span className="text-amber-600 dark:text-amber-400">
                    {jobDetail.current_query ? `Searching ${jobDetail.current_query} · ` : ''}{jobDetail.result_count || 0} businesses found
                  </span>
                )}
                {jobDetail.status === 'completed' && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {jobDetail.result_count} records found
                    {jobDetail.queries?.length > 1 && ` from ${jobDetail.queries.length} keywords`}
                  </span>
                )}
                {jobDetail.status === 'failed' && <span className="text-red-500">Failed: {jobDetail.error}</span>}
                {jobDetail.status === 'no_results' && <span className="text-amber-600 dark:text-amber-400">No results. {jobDetail.error}</span>}
                {jobDetail.imported && (
                  <span className="text-zinc-600 dark:text-zinc-300"> · {jobDetail.imported.added} added to Contacts ({jobDetail.imported.skipped} duplicates skipped)</span>
                )}
                {jobDetail.import_error && <span className="text-red-500"> · Import failed: {jobDetail.import_error}</span>}
              </p>
              {jobDetail.query_errors?.length > 0 && ['completed', 'failed', 'no_results'].includes(jobDetail.status) && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">
                  {jobDetail.query_errors.length === 1 ? 'One search term failed' : `${jobDetail.query_errors.length} search terms failed`} · {jobDetail.query_errors.map(q => q.query).join(', ')}
                  <button type="button" disabled={scraping} onClick={retryFailed} className="ms-2 font-semibold underline disabled:opacity-50">Retry failed terms</button>
                </p>
              )}
              {jobDetail.queries?.length > 1 && (
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {jobDetail.queries.map((q, i) => (
                    <span key={i} className="inline-block px-2 py-0.5 rounded text-[9px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">{q}</span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {jobDetail.status === 'completed' && jobDetail.result_count > 0 && (
                <>
                  <button onClick={() => handleDownload(selectedJob)}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors active:scale-[0.98]">
                    <FileCsv size={12} />
                    Download CSV
                  </button>
                  {jobDetail.imported && goView && (
                    <button onClick={() => goView('leads')}
                      className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors">
                      Open Contacts
                    </button>
                  )}
                  <button onClick={handleImport} disabled={importing || !visibleResults.length}
                    className="inline-flex items-center gap-1.5 px-4 h-8 rounded-lg text-[11px] font-medium bg-emerald-500 text-white hover:bg-emerald-600 transition-colors active:scale-[0.98] disabled:opacity-50">
                    <DownloadSimple size={12} />
                    {importing ? 'Importing...' : `${campaignId ? 'Add to campaign' : 'Add to Contacts'} (${selectedResults.size || visibleResults.length})`}
                  </button>
                  {canAddToCampaign && campaigns.length > 0 && (
                    <select aria-label="Destination campaign" className={smallField} value={campaignId} onChange={e => setCampaignId(e.target.value)}>
                      <option value="">Contacts only</option>
                      {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
                    </select>
                  )}
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 cursor-pointer select-none">
                    <input type="checkbox" checked={checkWA} onChange={e => setCheckWA(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-zinc-300 dark:border-zinc-600 text-emerald-500 focus:ring-emerald-500/40" />
                    Check WhatsApp
                  </label>
                </>
              )}
              <button onClick={() => { setSelectedJob(null); setJobDetail(null) }}
                className="inline-flex items-center px-3 h-8 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800/50 transition-colors">
                Close
              </button>
            </div>
          </div>

          {(jobDetail.status === 'pending' || jobDetail.status === 'running') && (
            <div className="p-8 flex flex-col items-center justify-center">
              <ArrowClockwise size={32} className="text-emerald-500 animate-spin mb-3" />
              <p className="text-xs text-zinc-500 dark:text-zinc-400">{jobDetail.progress?.message || 'Starting...'}</p>
            </div>
          )}

          {jobDetail.outcomes && (
            <dl className="grid grid-cols-2 gap-3 border-b border-zinc-100 p-4 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300 sm:grid-cols-4" aria-label="Search outcomes">
              {Object.entries({ contacts: 'Contacts from search', replied: 'Contacts who replied', with_deals: 'Contacts with deals', won: 'Contacts with wins' }).map(([key, title]) => (
                <div key={key}><dt>{title}</dt><dd className="mt-1 text-lg font-semibold text-zinc-900 dark:text-zinc-100">{jobDetail.outcomes[key] || 0}</dd></div>
              ))}
            </dl>
          )}
          {jobDetail.status === 'completed' && results.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center gap-2 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
                <LeadQualification value={qualification} onChange={value => { setQualification(value); setSelectedResults(new Set()) }} className={smallField} />
                <select aria-label="Contact status" value={resultStatus} onChange={e => { setResultStatus(e.target.value); setSelectedResults(new Set()) }} className={smallField}>
                  <option value="">All results</option><option value="new">New</option><option value="existing">Already in Contacts</option>
                </select>
                {views.some(view => view.filters?.qualification) && (
                  <select aria-label="Saved qualification views" value="" className={smallField} onChange={e => { setQualification(e.target.value); setSelectedResults(new Set()) }}>
                    <option value="">Saved qualification views</option>
                    {views.filter(view => view.filters?.qualification).map(view => <option key={view.id} value={view.filters.qualification}>{view.name}</option>)}
                  </select>
                )}
                {qualification && <form onSubmit={saveQualificationView} className="flex flex-wrap items-center gap-1">
                  <input className={smallField} aria-label="Qualification view name" placeholder="View name" value={viewName} onChange={e => setViewName(e.target.value)} maxLength={100} />
                  <button disabled={!viewName.trim()} className="px-1 text-xs font-medium text-emerald-700 disabled:opacity-40 dark:text-emerald-300">Save view</button>
                </form>}
                <button onClick={toggleAllResults}
                  className="inline-flex items-center gap-1 px-2.5 h-7 rounded text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors">
                  <Check size={10} />
                  {allSelected ? 'Deselect results' : 'Select results'}
                </button>
                <span className="text-[10px] text-zinc-400 dark:text-zinc-500">{selectedResults.size} selected</span>
              </div>
              {!visibleResults.length && <p className="p-4 text-sm text-zinc-500 dark:text-zinc-400">No businesses match these filters.</p>}
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-100 dark:border-zinc-800">
                    <th className="w-10 py-2.5 px-3"></th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Name</th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Category</th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Phone</th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Website</th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Rating</th>
                    <th className="text-left py-2.5 px-3 text-[11px] font-medium text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">Address</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleResults.map(({ result: r, index: i }) => (
                    <tr key={i} className="border-b border-zinc-50 dark:border-zinc-800/50 hover:bg-zinc-50 dark:hover:bg-zinc-800/30 transition-colors cursor-pointer"
                      onClick={() => toggleResult(i)}>
                      <td className="py-2.5 px-3">
                        <div className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${
                          selectedResults.has(i) ? 'bg-emerald-500 border-emerald-500' : 'border-zinc-300 dark:border-zinc-600'
                        }`}>
                          {selectedResults.has(i) && <Check size={10} className="text-white" weight="bold" />}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{r.title || r.name || '-'}</span>
                        <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">{r.existing ? 'Already in Contacts' : 'New'}</span>
                      </td>
                      <td className="py-2.5 px-3">
                        {r.category && <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">{r.category}</span>}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-zinc-600 dark:text-zinc-400 font-mono">{r.phone || '-'}</td>
                      <td className="py-2.5 px-3 text-xs text-zinc-600 dark:text-zinc-400 truncate max-w-[200px]">{r.website || r.web_site || '-'}</td>
                      <td className="py-2.5 px-3">
                        {r.review_rating > 0 && (
                          <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
                            {r.review_rating.toFixed(1)} ({r.review_count})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[250px]">{r.address || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </motion.div>
      )}

      <form onSubmit={handleScrape} className="mb-6 space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-5">
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium text-zinc-700 dark:text-zinc-200">Business type
            <textarea value={keywords} onChange={e => setKeywords(e.target.value)} rows={1} dir="auto"
              placeholder="Dentists" className={`mt-1 block ${field}`} />
          </label>
          <label className="text-sm font-medium text-zinc-700 dark:text-zinc-200">City or neighborhood
            <input value={location} onChange={e => { setLocation(e.target.value); setGeoInput('') }} dir="auto"
              placeholder="Nasr City, Cairo" className={`mt-1 block ${field}`} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {QUICK_KEYWORDS.slice(0, 6).map(term => (
            <button key={term} type="button" onClick={() => setKeywords(term)}
              className="rounded-full border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">{term}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {searches.length > 0 && (
            <select aria-label="Saved and recent searches" value="" onChange={e => reuseSearch(e.target.value)} className={smallField}>
              <option value="">Saved and recent searches</option>
              {searches.map(search => <option key={search.id} value={search.id}>{search.saved ? 'Saved · ' : ''}{search.keywords.replaceAll('\n', ', ')} · {search.location || search.geo}</option>)}
            </select>
          )}
          <button type="button" disabled={!keywords.trim() || (!location.trim() && !geoInput.trim())}
            onClick={() => { saveSearch(searchValues(), true); showToast('Search saved.') }}
            className="px-2 py-1.5 text-xs font-medium text-emerald-700 disabled:opacity-40 dark:text-emerald-300">Save search</button>
        </div>
        <details className="border-t border-zinc-100 pt-3 text-sm dark:border-zinc-800">
          <summary className="cursor-pointer text-zinc-700 dark:text-zinc-300">Advanced options</summary>
          <div className="mt-3 grid gap-3 text-xs text-zinc-600 dark:text-zinc-300 sm:grid-cols-2">
            <label>Search name<input value={jobName} onChange={e => setJobName(e.target.value)} className={`mt-1 block ${field}`} /></label>
            <label>Coordinates (latitude, longitude)<input value={geoInput} onChange={e => setGeoInput(e.target.value)} placeholder="30.0444,31.2357" className={`mt-1 block ${field}`} /></label>
            <label>Location preset<select className={`mt-1 block ${field}`} value="" onChange={event => {
              const preset = PRESET_LOCATIONS.find(item => item.name === event.target.value)
              if (preset) { setLocation(preset.name); setGeoInput(preset.geo); setZoom(preset.zoom); setLang(preset.lang) }
            }}>
              <option value="">Choose a preset</option>
              {PRESET_LOCATIONS.filter(item => item.geo).map(item => <option key={item.name}>{item.name}</option>)}
            </select></label>
            <label>Language<select value={lang} onChange={e => setLang(e.target.value)} className={`mt-1 block ${field}`}>
              {Object.entries({ en: 'English', ar: 'Arabic', de: 'German', fr: 'French', es: 'Spanish', pt: 'Portuguese', tr: 'Turkish', it: 'Italian', nl: 'Dutch' }).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>Search depth · {depth}<input className="mt-2 block w-full accent-emerald-600" type="range" min="1" max="20" value={depth} onChange={e => setDepth(Number(e.target.value))} /></label>
            <label>Zoom · {zoom}<input className="mt-2 block w-full accent-emerald-600" type="range" min="1" max="21" value={zoom} onChange={e => setZoom(Number(e.target.value))} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={autoImport} onChange={e => setAutoImport(e.target.checked)} /> Automatically add businesses to Contacts</label>
            {autoImport && <label className="flex items-center gap-2"><input type="checkbox" checked={checkWA} onChange={e => setCheckWA(e.target.checked)} /> Check WhatsApp when adding</label>}
          </div>
        </details>
        <button disabled={scraping} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-700">
          {scraping ? <ArrowClockwise size={16} className="animate-spin" /> : <MagnifyingGlass size={16} />}
          {scraping ? 'Starting search…' : 'Find businesses'}
        </button>
      </form>

      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}
        className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Search history</h2>
          <button onClick={loadJobs}
            className="inline-flex items-center gap-1 px-2.5 h-7 rounded text-[11px] font-medium text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800/50 transition-colors">
            <ArrowClockwise size={11} /> Refresh
          </button>
        </div>
        {jobs.length === 0 ? (
          <div className="p-8 text-center">
            <MagnifyingGlass size={32} className="text-zinc-300 dark:text-zinc-600 mx-auto mb-3" />
            <p className="text-xs text-zinc-400 dark:text-zinc-500">Your past searches will appear here.</p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {jobs.map(job => (
              <div key={job.id} className={`flex items-center gap-3 px-5 py-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/30 transition-colors cursor-pointer ${
                selectedJob === job.id ? 'bg-emerald-50 dark:bg-emerald-900/10' : ''
              }`} onClick={() => { setSelectedResults(new Set()); setSelectedJob(job.id); setJobDetail(job) }}>
                <div className={`w-2 h-2 rounded-full shrink-0 ${
                  job.status === 'completed' ? 'bg-emerald-500' :
                  job.status === 'running' ? 'bg-amber-500 animate-pulse' :
                  job.status === 'failed' ? 'bg-red-500' :
                  job.status === 'no_results' ? 'bg-amber-500' : 'bg-zinc-300 dark:bg-zinc-600'
                }`} />
                <div className="flex-1 min-w-0">
                  <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate block">{job.name || job.queries?.[0]}</span>
                  <span className="text-[10px] text-zinc-400 dark:text-zinc-500">
                    {job.status === 'no_results' ? 'no results' : job.status}
                    {job.result_count > 0 && <span className="text-emerald-600 dark:text-emerald-400 font-medium"> · {job.result_count} records</span>}
                    {job.imported && <span> · {job.imported.added} in Contacts</span>}
                    {job.outcomes && (
                      <span className="block text-zinc-600 dark:text-zinc-300">{job.outcomes.replied || 0} replied · {job.outcomes.with_deals || 0} with deals · {job.outcomes.won || 0} with wins</span>
                    )}
                    {job.queries?.length > 1 && <span className="text-zinc-400"> · {job.queries.length} keywords</span>}
                    {job.status === 'failed' && job.error && <span className="text-red-500"> · {job.error}</span>}
                  </span>
                </div>
                {job.status === 'completed' && job.result_count > 0 && (
                  <button onClick={(e) => { e.stopPropagation(); handleDownload(job.id) }}
                    className="p-1.5 rounded text-zinc-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors shrink-0" title="Download CSV">
                    <FileCsv size={14} />
                  </button>
                )}
                <button onClick={(e) => { e.stopPropagation(); handleDelete(job.id) }}
                  className="p-1.5 rounded text-zinc-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors shrink-0">
                  <Trash size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </motion.div>
    </div>
  )
}
