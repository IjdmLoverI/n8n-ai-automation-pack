/** Fictional sample payloads used by the docs, the demo script and the tests. */

export const SAMPLE_PAYLOADS = {
  leadHot: {
    name: 'Priya Natarajan',
    email: 'priya.natarajan@fernbrook-dental.test',
    company: 'Fernbrook Dental Group (demo)',
    phone: '+1 555 0142',
    message:
      'We are opening a second clinic and need a quote for 40 workstations, 6 standing desks and a reception area. Budget around $25,000, and we need delivery by the end of the month.',
    budget: '$25,000',
    source: 'website',
  },
  leadCold: {
    name: 'Sam Ortiz',
    email: 'sam.ortiz.home@gmail.com',
    company: '',
    message: 'Hi, what are your prices for a single desk chair?',
    source: 'website',
  },
  leadSpam: {
    name: 'Growth Team',
    email: 'offers@rankfast-media.test',
    message: 'We offer SEO services and high quality backlinks to rank your site on page one. Reply for a price list.',
    source: 'website',
  },
  leadExisting: {
    name: 'Ines Moreau',
    email: 'Ines.Moreau@harborline-studio.test',
    company: 'Harborline Studio (demo)',
    message: 'Following up on the webinar: can you send a proposal to roll out sit-stand desks for 18 people next week?',
    budget: '12k',
    source: 'webinar',
  },
  ticketBilling: {
    id: 'T-1042',
    subject: 'Charged twice for order #5521',
    body: 'Hi, I was charged twice for my order #5521 yesterday. This is unacceptable, please refund the duplicate payment today.',
    customer_name: 'Jordan Pike',
    customer_email: 'jordan.pike@example.test',
  },
  ticketShippingEs: {
    id: 'T-1043',
    subject: 'Mi pedido no ha llegado',
    body: 'Hola, mi pedido #5530 no ha llegado y el seguimiento no se actualiza desde hace una semana. ¿Podéis revisarlo? Gracias.',
    customer_name: 'Lucía Ferrer',
    customer_email: 'lucia.ferrer@example.test',
  },
  ticketTechnicalDe: {
    id: 'T-1044',
    subject: 'Anmeldung funktioniert nicht',
    body: 'Hallo, ich kann mich seit gestern nicht anmelden. Das Passwort wurde zurückgesetzt, aber es kommt immer ein Fehler. Bitte um Hilfe.',
    customer_name: 'Matthias Vogel',
    customer_email: 'matthias.vogel@example.test',
  },
}

export type SamplePayloadName = keyof typeof SAMPLE_PAYLOADS
