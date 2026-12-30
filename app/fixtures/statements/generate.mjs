// Generates two fake one-page statement PDFs (no dependencies, hand-written PDF syntax).
// All names and numbers are fictional. Run: node fixtures/statements/generate.mjs
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))

const escapePdf = (text) => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')

function buildPdf(lines) {
  const content = [
    'BT',
    '/F1 11 Tf',
    '14 TL',
    '50 780 Td',
    ...lines.map((line) => `(${escapePdf(line)}) Tj T*`),
    'ET',
  ].join('\n')

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
  ]

  let pdf = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'))
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(pdf, 'latin1')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

const row = (date, description, amount) =>
  `${date}  ${description.padEnd(34)}${amount.padStart(12)}`

const checking = [
  'Fake Bank Checking ****0001',
  'Statement period: 2026-09-01 to 2026-09-30',
  'Currency: USD',
  '',
  'Opening balance                              1,000.00',
  '',
  'Date    Description                             Amount',
  row('03 Sep', 'CORNER GROCER #12', '-45.20'),
  row('05 Sep', 'CITY TRANSIT *TRIP 8812', '-12.50'),
  row('15 Sep', 'SALARY ACME CORP', '3,000.00'),
  row('20 Sep', 'PAYMENT TO FAKE VISA ****0002', '-500.00'),
  row('25 Sep', 'NETFLIX.COM', '-15.98'),
  '',
  'Closing balance                              3,426.32',
]

const visa = [
  'Fake Visa ****0002',
  'Statement period: 2026-09-01 to 2026-09-30',
  'Currency: USD',
  'Balances are shown as card debt: negative means you owe the bank.',
  '',
  'Opening balance                             -1,000.00',
  '',
  'Date    Description                             Amount',
  row('02 Sep', 'METRO EATS *ORDER 1123', '-23.40'),
  row('12 Sep', 'AMAZON MKTPLACE', '-89.99'),
  row('21 Sep', 'PAYMENT RECEIVED - THANK YOU', '500.00'),
  row('28 Sep', 'SPOTIFY', '-10.98'),
  '',
  'Closing balance                               -624.37',
]

writeFileSync(join(dir, 'checking-2026-09.pdf'), buildPdf(checking))
writeFileSync(join(dir, 'visa-2026-09.pdf'), buildPdf(visa))
console.log('Wrote checking-2026-09.pdf and visa-2026-09.pdf')
