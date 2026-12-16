/** Writes small single-page text PDFs (sample invoices) with the standard Type 1 fonts. */

export interface PdfLine {
  text: string
  font?: 'sans' | 'bold' | 'mono'
  size?: number
  /** Extra space before this line, in points. */
  gapBefore?: number
}

const FONT_KEYS = { sans: 'F1', bold: 'F2', mono: 'F3' } as const

function escapePdfText(input: string): string {
  return input
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

export function renderPdf(lines: PdfLine[]): Buffer {
  const pageHeight = 842
  let y = pageHeight - 64
  const ops: string[] = []
  for (const line of lines) {
    const size = line.size ?? 10
    y -= (line.gapBefore ?? 0) + size * 1.45
    ops.push(`BT /${FONT_KEYS[line.font ?? 'sans']} ${size} Tf 56 ${y.toFixed(1)} Td (${escapePdfText(line.text)}) Tj ET`)
  }
  const content = ops.join('\n')

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 ${pageHeight}] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ]

  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefStart = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
