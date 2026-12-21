import { describe, expect, it } from 'vitest'
import { airportForPort, contactEmails, countryKey, portKey } from '../logistics/geo'

describe('countryKey', () => {
  it('yazım farklarını eşler', () => {
    for (const v of ['South Korea', 'Güney Kore', 'S. KOREA', 'Korea', 'Republic of Korea', 'KR']) expect(countryKey(v)).toBe('kr')
    expect(countryKey('Türkiye')).toBe('tr'); expect(countryKey('TURKEY')).toBe('tr')
    expect(countryKey('Morocco')).toBe(countryKey('Fas'))
    expect(countryKey('Brazil')).toBe('brazil'); expect(countryKey('  ')).toBeNull(); expect(countryKey(null)).toBeNull()
    expect(countryKey('North Korea')).not.toBe('kr')
  })
})
describe('liman → havalimanı', () => {
  const guide = [{ port_name: 'Kazablanka', airports: ['CMN'] }, { port_name: 'Singapore', airports: ['SIN', 'XSP'] }]
  it('ad farklarına rağmen bulur', () => {
    expect(portKey('Port of Casablanca')).toBe('casablanca')
    expect(airportForPort('CASABLANCA', guide)).toEqual({ code: 'CMN', others: [] })
    expect(airportForPort('Singapur limanı', guide)).toEqual({ code: 'SIN', others: ['XSP'] })
  })
  it('rehberde yoksa uydurmaz', () => {
    expect(airportForPort('Tangier', guide)).toBeNull(); expect(airportForPort(null, guide)).toBeNull()
  })
})
describe('contactEmails', () => {
  it('geçerli ve tekrarsız adresleri alır', () => {
    expect(contactEmails([{ email: ' Ops@Fwd.co.kr ' }, { email: 'ops@fwd.co.kr' }, { email: 'bozuk' }, { email: 'a@b.com, c@d.com' }, { name: 'x' }, null])).toEqual(['ops@fwd.co.kr'])
    expect(contactEmails('x')).toEqual([])
  })
})
