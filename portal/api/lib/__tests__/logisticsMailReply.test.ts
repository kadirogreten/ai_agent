import { describe, expect, it } from 'vitest'
import { bareVesselName, buildReply, guessLang, replySubject, textToHtml, validateReply } from '../logistics/mailReply'

const base = { reference: 'PML262331', vessel_name: 'BOZBURUN M', to_name: 'Kadircan Oruk', original_subject: 'MV BOZBURUN M - KORE-FAS GEMİ YEDEK PARÇA TALEBİ', sender_name: 'Kadir Öğreten', org_name: 'Patika Marine Logistics' }
const allOk = ['pickup', 'packages', 'cargo_type', 'ready', 'destination', 'deadline'].map((key) => ({ key: key as never, ok: true }))

describe('buildReply', () => {
  it('eksik varsa yalnız eksikleri ister', () => {
    const d = buildReply({ ...base, lang: 'tr', checklist: allOk.map((c) => (['packages', 'deadline'].includes(c.key) ? { ...c, ok: false } : c)) })
    expect(d.kind).toBe('missing_info')
    expect(d.missing.length).toBe(2)
    expect(d.body).toContain('Merhaba Kadircan Oruk,')
    expect(d.body).toContain('- Paket adedi')
    expect(d.body).toContain('- Geminin limana varış tarihi')
    expect(d.body).not.toContain('Toplama adresi')
    expect(d.body).toContain('PML262331')
    expect(d.body.endsWith('Kadir Öğreten\nPatika Marine Logistics')).toBe(true)
  })
  it('eksik yoksa işin açıldığını bildirir; süre sözü vermez', () => {
    const d = buildReply({ ...base, lang: 'tr', checklist: allOk })
    expect(d.kind).toBe('job_created')
    expect(d.body).toContain('MV BOZBURUN M için kaydınızı PML262331 referansıyla açtık')
    expect(d.body).not.toMatch(/saat|gün içinde|- /)
  })
  it('İngilizce ve adsız', () => {
    const d = buildReply({ ...base, to_name: null, vessel_name: null, lang: 'en', checklist: [{ key: 'ready' as never, ok: false }] })
    expect(d.body).toContain('Dear Sir/Madam,')
    expect(d.body).toContain('- Date the cargo will be ready for collection')
    expect(d.body).toContain('Best regards,')
  })
  it('addaki satır sonu metne taşınmaz', () => {
    expect(buildReply({ ...base, to_name: 'A\nBcc: x@y.z', lang: 'en', checklist: allOk }).body.split('\n')[0]).toBe('Dear A Bcc: x@y.z,')
  })
})

describe('replySubject', () => {
  it('PML ekler, RE yığmaz, tek satır tutar', () => {
    expect(replySubject('RE: Re: Spares', 'PML262331')).toBe('RE: Spares [PML262331]')
    expect(replySubject('Spares pml262331', 'PML262331')).toBe('RE: Spares pml262331')
    expect(replySubject(null, 'PML262331')).toBe('RE: Talebiniz [PML262331]')
    expect(replySubject('a\r\nBcc: x', 'PML262331')).not.toMatch(/[\r\n]/)
  })
})

describe('yardımcılar', () => {
  it('gemi adındaki önek tekrarlanmaz', () => {
    for (const v of ['MV BOZBURUN M', 'M/V BOZBURUN M', 'M.V. BOZBURUN M', 'mt BOZBURUN M', 'BOZBURUN M']) expect(bareVesselName(v)).toBe('BOZBURUN M')
    expect(bareVesselName('MVP STAR')).toBe('MVP STAR')
    expect(buildReply({ ...base, vessel_name: 'MV BOZBURUN M', lang: 'tr', checklist: allOk }).body).toContain('MV BOZBURUN M için')
    expect(buildReply({ ...base, vessel_name: 'MV BOZBURUN M', lang: 'tr', checklist: allOk }).body).not.toContain('MV MV')
  })
  it('dil tahmini', () => {
    expect(guessLang('MV BOZBURUN M - KORE-FAS GEMİ YEDEK PARÇA TALEBİ')).toBe('tr')
    expect(guessLang('Please quote 2 pallets from Busan')).toBe('en')
    expect(guessLang(null)).toBe('en')
  })
  it('HTML kaçışı', () => {
    expect(textToHtml('a <b>&"x"\nb')).toContain('a &lt;b&gt;&amp;&quot;x&quot;<br>b')
  })
  it('gönderim denetimi', () => {
    expect(validateReply({ subject: 'RE: x', body: 'Merhaba, kaydınız açıldı.', kind: 'job_created' })).toMatchObject({ ok: true, kind: 'job_created' })
    expect(validateReply({ subject: 'a\nb', body: 'kısa' })).toMatchObject({ ok: false })
    expect(validateReply({ subject: 'x', body: 'y'.repeat(5001) })).toMatchObject({ ok: false })
    expect(validateReply({ subject: 'x', body: 'yeterince uzun metin', kind: 'zzz' })).toMatchObject({ ok: true, kind: 'other' })
  })
})
