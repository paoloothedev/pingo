const options = [
  ['', 'Any business'],
  ['phone', 'Has phone'],
  ['no_phone', 'Missing phone'],
  ['website', 'Has website'],
  ['no_website', 'Missing website'],
  ['phone_no_website', 'Has phone, no website'],
]

export default function LeadQualification({ value, onChange, className }) {
  return (
    <select aria-label="Lead qualification" value={value} onChange={event => onChange(event.target.value)} className={className}>
      {options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  )
}

export function matchesQualification(filter, result) {
  const phone = Boolean(result.phone?.trim())
  const site = (result.website || result.web_site || '').trim()
  const website = !!site && !/facebook|instagram|tiktok/i.test(site)
  switch (filter) {
    case 'phone': return phone
    case 'no_phone': return !phone
    case 'website': return website
    case 'no_website': return !website
    case 'phone_no_website': return phone && !website
    default: return true
  }
}
