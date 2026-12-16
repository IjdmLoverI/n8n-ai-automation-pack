import { asRecord, bearerToken, json, Router } from '../http.ts'
import { invoicePdf, SAMPLE_INVOICES } from '../invoices.ts'
import { now, type MockService } from '../service.ts'

/**
 * HTTP stand-in for IMAP (mailboxes, fetch with \Seen, attachments) and SMTP (send, drafts).
 * In production these steps map to n8n's Email Trigger (IMAP) and Send Email (SMTP) or Gmail nodes.
 */

interface Attachment {
  id: string
  filename: string
  contentType: string
  content: Buffer
}

export interface InboxMessage {
  id: string
  mailbox: string
  from: string
  to: string
  subject: string
  date: string
  text: string
  seen: boolean
  attachments: Attachment[]
}

export interface OutgoingMail {
  id: string
  kind: 'sent' | 'draft'
  from: string
  to: string
  subject: string
  text: string
  html?: string
  inReplyTo?: string
  createdAt: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAILBOXES = ['invoices', 'support']

function publicMessage(message: InboxMessage) {
  return {
    ...message,
    attachments: message.attachments.map(({ id, filename, contentType, content }) => ({
      id,
      filename,
      contentType,
      size: content.length,
    })),
  }
}

export function createMailService(token: string): MockService & {
  inbox: InboxMessage[]
  outbox: OutgoingMail[]
  deliver: (input: unknown) => InboxMessage | string
} {
  const inbox: InboxMessage[] = []
  const outbox: OutgoingMail[] = []
  let seq = 0

  const nextId = (prefix: string) => `${prefix}_${String(++seq).padStart(4, '0')}`

  function deliver(input: unknown): InboxMessage | string {
    const body = asRecord(input)
    const mailbox = String(body.mailbox ?? 'invoices')
    if (!MAILBOXES.includes(mailbox)) return `Unknown mailbox "${mailbox}"`
    const attachments: Attachment[] = []
    for (const raw of Array.isArray(body.attachments) ? body.attachments : []) {
      const att = asRecord(raw)
      if (typeof att.sampleInvoice === 'string') {
        const sample = SAMPLE_INVOICES[att.sampleInvoice]
        if (!sample) return `Unknown sample invoice "${att.sampleInvoice}"`
        attachments.push({
          id: nextId('att'),
          filename: `${sample.number}.pdf`,
          contentType: 'application/pdf',
          content: invoicePdf(sample),
        })
      } else if (typeof att.contentBase64 === 'string' && typeof att.filename === 'string') {
        attachments.push({
          id: nextId('att'),
          filename: att.filename,
          contentType: String(att.contentType ?? 'application/octet-stream'),
          content: Buffer.from(att.contentBase64, 'base64'),
        })
      } else {
        return 'Each attachment needs sampleInvoice, or filename and contentBase64'
      }
    }
    const message: InboxMessage = {
      id: nextId('msg'),
      mailbox,
      from: String(body.from ?? 'sender@example.test'),
      to: String(body.to ?? `${mailbox}@larchmere-goods.test`),
      subject: String(body.subject ?? '(no subject)'),
      date: now().toISOString(),
      text: String(body.text ?? ''),
      seen: false,
      attachments,
    }
    inbox.push(message)
    return message
  }

  function outgoing(kind: OutgoingMail['kind'], input: unknown) {
    const body = asRecord(input)
    const to = String(body.to ?? '')
    const subject = String(body.subject ?? '')
    const textBody = String(body.text ?? '')
    if (!EMAIL_RE.test(to)) return json(422, { error: 'invalid_recipient', message: `"${to}" is not a valid address` })
    if (!subject.trim()) return json(422, { error: 'missing_subject' })
    if (!textBody.trim() && !body.html) return json(422, { error: 'missing_body' })
    const mail: OutgoingMail = {
      id: nextId(kind === 'sent' ? 'out' : 'draft'),
      kind,
      from: String(body.from ?? 'ops@larchmere-goods.test'),
      to,
      subject,
      text: textBody,
      html: typeof body.html === 'string' ? body.html : undefined,
      inReplyTo: typeof body.inReplyTo === 'string' ? body.inReplyTo : undefined,
      createdAt: now().toISOString(),
    }
    outbox.push(mail)
    return json(kind === 'sent' ? 202 : 201, { id: mail.id, status: kind === 'sent' ? 'queued' : 'draft' })
  }

  const router = new Router()

  router.get('/mailboxes/:box/messages', (req) => {
    const unseenOnly = req.query.get('unseen') === 'true'
    const messages = inbox.filter((m) => m.mailbox === req.params.box && (!unseenOnly || !m.seen))
    return json(200, { messages: messages.map(publicMessage) })
  })

  // Like IMAP FETCH without PEEK: returned messages are flagged \Seen in the same step, so two pollers never
  // pick up the same mail.
  router.post('/mailboxes/:box/fetch', (req) => {
    const limit = Math.min(Number(asRecord(req.body).limit ?? 10) || 10, 50)
    const picked = inbox.filter((m) => m.mailbox === req.params.box && !m.seen).slice(0, limit)
    for (const message of picked) message.seen = true
    return json(200, { messages: picked.map(publicMessage) })
  })

  router.post('/mailboxes/:box/messages', (req) => {
    const result = deliver({ ...asRecord(req.body), mailbox: req.params.box })
    return typeof result === 'string' ? json(400, { error: 'bad_request', message: result }) : json(201, publicMessage(result))
  })

  router.get('/messages/:id', (req) => {
    const message = inbox.find((m) => m.id === req.params.id)
    return message ? json(200, publicMessage(message)) : json(404, { error: 'message_not_found' })
  })

  router.get('/messages/:id/attachments/:att', (req) => {
    const attachment = inbox.find((m) => m.id === req.params.id)?.attachments.find((a) => a.id === req.params.att)
    if (!attachment) return json(404, { error: 'attachment_not_found' })
    return {
      status: 200,
      body: attachment.content,
      headers: {
        'content-type': attachment.contentType,
        'content-disposition': `attachment; filename="${attachment.filename}"`,
      },
    }
  })

  router.post('/messages/:id/flags', (req) => {
    const message = inbox.find((m) => m.id === req.params.id)
    if (!message) return json(404, { error: 'message_not_found' })
    const seen = asRecord(req.body).seen
    if (typeof seen === 'boolean') message.seen = seen
    return json(200, { id: message.id, seen: message.seen })
  })

  router.post('/send', (req) => outgoing('sent', req.body))
  router.post('/drafts', (req) => outgoing('draft', req.body))
  router.get('/outbox', () => json(200, { messages: outbox.filter((m) => m.kind === 'sent') }))
  router.get('/drafts', () => json(200, { messages: outbox.filter((m) => m.kind === 'draft') }))

  return {
    name: 'mail',
    prefix: '/mail',
    router,
    inbox,
    outbox,
    deliver,
    authorize: (req) => (bearerToken(req.headers) === token ? undefined : json(401, { error: 'unauthorized' })),
    reset: () => {
      inbox.length = 0
      outbox.length = 0
      seq = 0
    },
    snapshot: () => ({
      inbox: inbox.map(publicMessage),
      sent: outbox.filter((m) => m.kind === 'sent'),
      drafts: outbox.filter((m) => m.kind === 'draft'),
    }),
  }
}
