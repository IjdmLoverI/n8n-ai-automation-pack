import { describe, expect, it } from 'vitest'
import { columnToIndex, formatA1, indexToColumn, parseA1 } from '../../src/mocks/services/a1.ts'

describe('A1 notation', () => {
  it('converts columns both ways, past Z', () => {
    expect(['A', 'K', 'Z', 'AA', 'AZ', 'BA'].map(columnToIndex)).toEqual([0, 10, 25, 26, 51, 52])
    expect([0, 25, 26, 52].map(indexToColumn)).toEqual(['A', 'Z', 'AA', 'BA'])
  })

  it('parses whole sheets, open ranges, cells and quoted names', () => {
    expect(parseA1('Leads')).toEqual({ sheet: 'Leads' })
    expect(parseA1('Leads!A:K')).toMatchObject({ sheet: 'Leads', startCol: 0, endCol: 10, startRow: undefined, endRow: undefined })
    expect(parseA1('Invoices!L5:O5')).toMatchObject({ startRow: 5, endRow: 5, startCol: 11, endCol: 14 })
    expect(parseA1("'Q3 Ads'!B2")).toMatchObject({ sheet: 'Q3 Ads', startRow: 2, endRow: 2, startCol: 1, endCol: 1 })
    expect(() => parseA1('Leads!1A')).toThrow()
  })

  it('formats ranges the way Google returns them', () => {
    expect(formatA1({ sheet: 'Leads', startRow: 2, startCol: 0, endRow: 2, endCol: 10 })).toBe('Leads!A2:K2')
    expect(formatA1({ sheet: 'Leads', startRow: 3, startCol: 0, endRow: 3, endCol: 0 })).toBe('Leads!A3')
    expect(formatA1({ sheet: 'Q3 Ads', startRow: 1, startCol: 1 })).toBe("'Q3 Ads'!B1")
  })
})
