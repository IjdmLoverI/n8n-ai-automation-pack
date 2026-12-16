/** Deterministic support ticket triage and reply drafting in the customer's language. */

export interface TicketInput {
  id?: string
  subject?: string
  body?: string
  customer_name?: string
  customer_email?: string
}

export type Category = 'billing' | 'shipping' | 'technical' | 'account' | 'feedback' | 'other'
export type Urgency = 'low' | 'normal' | 'high' | 'critical'
export type Sentiment = 'negative' | 'neutral' | 'positive'
export type Language = 'en' | 'es' | 'de' | 'fr' | 'uk'

export interface Triage {
  category: Category
  urgency: Urgency
  sentiment: Sentiment
  language: Language
  summary: string
}

const STOPWORDS: Record<Exclude<Language, 'uk'>, string[]> = {
  en: ['the', 'and', 'is', 'my', 'i', 'it', 'not', 'to', 'you', 'please', 'with', 'for', 'have', 'was'],
  es: ['el', 'la', 'de', 'que', 'y', 'en', 'los', 'mi', 'por', 'pedido', 'hola', 'gracias', 'no', 'una', 'me'],
  de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ich', 'mein', 'meine', 'bitte', 'hallo', 'danke', 'mit', 'wurde'],
  fr: ['le', 'la', 'et', 'est', 'pas', 'je', 'mon', 'ma', 'merci', 'bonjour', 'commande', 'une', 'avec'],
}

export function detectLanguage(text: string): Language {
  if (/[іїєґ]/i.test(text) || /[а-яё]{3,}/i.test(text)) return 'uk'
  const words = text.toLowerCase().match(/[a-zäöüßáéíóúñàèçâêô']+/g) ?? []
  let best: Language = 'en'
  let bestScore = 0
  for (const [lang, list] of Object.entries(STOPWORDS) as [Exclude<Language, 'uk'>, string[]][]) {
    const score = words.filter((w) => list.includes(w)).length
    if (score > bestScore) {
      best = lang
      bestScore = score
    }
  }
  return best
}

const CATEGORY_RULES: { category: Category; re: RegExp }[] = [
  { category: 'billing', re: /(charged|charge|invoice|refund|payment|card|billing|cobr|factura|reembolso|rechnung|zahlung|erstattung|abgebucht|facture|rembours)/i },
  { category: 'shipping', re: /(deliver|shipping|tracking|package|parcel|arrived|courier|env[ií]o|paquete|llegad|seguimiento|lieferung|paket|sendung|angekommen|livraison|colis)/i },
  { category: 'technical', re: /(error|bug|crash|log ?in|password|not working|broken link|website|app\b|fehler|funktioniert nicht|no funciona|erreur)/i },
  { category: 'account', re: /(account|profile|e-?mail address|delete my|cuenta|konto|compte)/i },
  { category: 'feedback', re: /(suggestion|feature request|love|great job|feedback|idea)/i },
]

const CRITICAL_RE = /(fraud|hacked|security|data breach|lawyer|legal action|chargeback|unauthori[sz]ed)/i
const HIGH_RE = /(urgent|asap|immediately|today|twice|double|third time|cancel|dringend|sofort|urgente|inmediato|zweimal|dos veces|doppelt)/i
const NEGATIVE_RE = /(angry|terrible|worst|unacceptable|disappointed|frustrat|ridiculous|annoyed|enfadad|inaceptable|decepcionad|verärgert|enttäuscht|unverschämt|inacceptable|furious)/i
const POSITIVE_RE = /(thank you so much|love|great|awesome|happy|excellent|perfect|encanta|genial|toll|super)/i

export function triageTicket(ticket: TicketInput): Triage {
  const text = `${ticket.subject ?? ''}\n${ticket.body ?? ''}`
  const category = CATEGORY_RULES.find((r) => r.re.test(text))?.category ?? 'other'
  const urgency: Urgency = CRITICAL_RE.test(text)
    ? 'critical'
    : HIGH_RE.test(text)
      ? 'high'
      : category === 'feedback'
        ? 'low'
        : 'normal'
  const sentiment: Sentiment = NEGATIVE_RE.test(text) ? 'negative' : POSITIVE_RE.test(text) ? 'positive' : 'neutral'
  const subject = (ticket.subject ?? '').trim() || 'No subject'
  const summary = `${category[0]?.toUpperCase()}${category.slice(1)} request (${urgency} urgency): ${subject}.`
  return { category, urgency, sentiment, language: detectLanguage(text), summary }
}

interface ReplyCopy {
  greeting: (name: string) => string
  body: Record<Category, string>
  apology: string
  signoff: string
  subjectPrefix: string
}

const COPY: Partial<Record<Language, ReplyCopy>> & { en: ReplyCopy } = {
  en: {
    greeting: (n) => `Hi ${n},`,
    body: {
      billing: 'We have checked your payment. If you were charged more than once, the duplicate charge will be refunded to your card within 3-5 business days.',
      shipping: 'We have contacted the courier about your parcel and will send you the updated tracking details within 24 hours.',
      technical: 'Our team is looking into the problem you described. In the meantime, clearing the browser cache and signing in again usually helps.',
      account: 'We can help with your account. For security, please reply from the email address registered on the account.',
      feedback: 'Thank you for the feedback. We have shared it with the product team.',
      other: 'Thank you for your message. We are looking into it and will reply with details shortly.',
    },
    apology: 'We are sorry for the trouble this has caused.',
    signoff: 'Kind regards,\nLarchmere Goods support (demo)',
    subjectPrefix: 'Re:',
  },
  es: {
    greeting: (n) => `Hola ${n}:`,
    body: {
      billing: 'Hemos revisado tu pago. Si se realizó un cobro duplicado, lo reembolsaremos en tu tarjeta en un plazo de 3 a 5 días hábiles.',
      shipping: 'Hemos contactado con la empresa de transporte y te enviaremos el seguimiento actualizado en 24 horas.',
      technical: 'Nuestro equipo está revisando el problema. Mientras tanto, borrar la caché del navegador e iniciar sesión de nuevo suele ayudar.',
      account: 'Podemos ayudarte con tu cuenta. Por seguridad, responde desde el correo registrado en la cuenta.',
      feedback: 'Gracias por tus comentarios. Los hemos compartido con el equipo de producto.',
      other: 'Gracias por tu mensaje. Lo estamos revisando y te responderemos en breve.',
    },
    apology: 'Sentimos mucho las molestias.',
    signoff: 'Un saludo,\nSoporte de Larchmere Goods (demo)',
    subjectPrefix: 'Re:',
  },
  de: {
    greeting: (n) => `Hallo ${n},`,
    body: {
      billing: 'Wir haben Ihre Zahlung geprüft. Eine doppelte Abbuchung erstatten wir innerhalb von 3-5 Werktagen auf Ihre Karte.',
      shipping: 'Wir haben den Paketdienst kontaktiert und senden Ihnen innerhalb von 24 Stunden die aktuelle Sendungsverfolgung.',
      technical: 'Unser Team prüft das Problem. Bis dahin hilft es meist, den Browser-Cache zu leeren und sich neu anzumelden.',
      account: 'Wir helfen Ihnen gern mit Ihrem Konto. Bitte antworten Sie aus Sicherheitsgründen von der hinterlegten E-Mail-Adresse.',
      feedback: 'Vielen Dank für Ihr Feedback. Wir haben es an das Produktteam weitergegeben.',
      other: 'Vielen Dank für Ihre Nachricht. Wir prüfen sie und melden uns in Kürze.',
    },
    apology: 'Wir entschuldigen uns für die Unannehmlichkeiten.',
    signoff: 'Freundliche Grüße\nLarchmere Goods Support (Demo)',
    subjectPrefix: 'AW:',
  },
}

export function draftSupportReply(ticket: TicketInput, triage: Partial<Triage>) {
  const language = (triage.language ?? 'en') as Language
  const copy = COPY[language] ?? COPY.en
  const category = (triage.category ?? 'other') as Category
  const name = (ticket.customer_name ?? '').trim().split(/\s+/)[0] || (language === 'de' ? 'Kundin, Kunde' : 'there')
  const apology = triage.sentiment === 'negative' || triage.urgency === 'high' || triage.urgency === 'critical' ? `${copy.apology} ` : ''
  return {
    subject: `${copy.subjectPrefix} ${ticket.subject ?? ''}`.trim(),
    body: `${copy.greeting(name)}\n\n${apology}${copy.body[category] ?? copy.body.other}\n\n${copy.signoff}`,
    language: COPY[language] ? language : 'en',
  }
}
