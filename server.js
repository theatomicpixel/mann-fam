require('dotenv').config();
const express   = require('express');
const path      = require('path');
const { execFile }  = require('child_process');
const { createClient } = require('@supabase/supabase-js');
const Anthropic  = require('@anthropic-ai/sdk');
const { Resend } = require('resend');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const _ical      = require('ical-generator');
const ical       = _ical.default || _ical;

const app = express();
app.use(express.json({ limit: '20mb' }));

// ── Clients ───────────────────────────────────────────────
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY
);
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const resend    = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const TZ        = process.env.TIMEZONE || 'America/Chicago';

// ── Serve frontend ────────────────────────────────────────
app.use(express.static(path.join(__dirname)));

// ── GET /events ───────────────────────────────────────────
app.get('/events', async (req, res) => {
  const { data, error } = await supabase
    .from('events')
    .select('*')
    .order('date', { ascending: true })
    .order('time', { ascending: true });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// ── DELETE /events/:id ────────────────────────────────────
app.delete('/events/:id', async (req, res) => {
  const { error } = await supabase.from('events').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// ── PATCH /events/:id ─────────────────────────────────────
app.patch('/events/:id', async (req, res) => {
  const { title, date, time, ampm, who, location } = req.body;
  const { data, error } = await supabase
    .from('events')
    .update({ title, date, time, ampm, who, location: location || null })
    .eq('id', req.params.id)
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// ── POST /events ──────────────────────────────────────────
app.post('/events', async (req, res) => {
  const events = Array.isArray(req.body) ? req.body : [req.body];
  const rows = events.map(ev => ({
    title:    ev.title,
    date:     ev.date,
    time:     ev.time,
    ampm:     ev.ampm,
    who:      ev.who || [],
    location: ev.location || null,
  }));
  const { data, error } = await supabase.from('events').insert(rows).select();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

// ── Parse helpers ─────────────────────────────────────────
function buildSystemPrompt() {
  const now      = new Date();
  const today    = now.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric', year:'numeric' });
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const tomorrowStr = tomorrow.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric', year:'numeric' });
  return `You are an event parser for the Mann family.

Family members:
- Austin Mann, Esther Havens Mann, Olivia Rosa Mann → manns
- Emily Smith, Brian Smith, Boone Smith (age 14), Vera Smith, Hazel Smith → smiths
- Lesley Kempin, Matt Kempin, Graham Kempin, Dawson Kempin, Clay Kempin → kempins
- David Mann, Rhonda Mann → parents

Shortcuts: D=Dawson, G=Graham, North Y=North YMCA Wichita.
Today is ${today}. Tomorrow is ${tomorrowStr}.

RELATIVE DATES — resolve these yourself, never ask about them:
- "tonight" / "today" → ${now.toISOString().slice(0,10)}
- "tomorrow" → ${tomorrow.toISOString().slice(0,10)}
- "this weekend" → upcoming Saturday/Sunday
- "next [weekday]" → the next occurrence of that day
- Assume current year unless a date has already passed this year

TITLE RULES — always "First name — Activity" or "First name — Activity vs Opponent"
- First name first. Em dash. Activity in Title Case.
- One entry per person. Never join two names with &.
- Examples: "Boone — Soccer vs Rolph" / "Graham — Soccer" / "Family — Bible Study"

CRITICAL RULE — Every event MUST have all 4 fields:
1. WHO — which family member(s)
2. WHAT — the activity/title
3. WHEN — specific date AND time
4. WHERE — location

Only use clarifying_question if genuinely impossible to determine (e.g. "Tuesday" with no week context). Never ask about relative dates — resolve them yourself.

Extract ALL events you find. Use the save_events tool.`;
}

const PARSE_TOOL = {
  name: 'save_events',
  description: 'Save parsed family events, or ask a clarifying question if who/what/when/where is missing',
  input_schema: {
    type: 'object',
    properties: {
      events: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title:    { type: 'string' },
            date:     { type: 'string', description: 'YYYY-MM-DD' },
            time:     { type: 'string', description: 'H:MM' },
            ampm:     { type: 'string', enum: ['AM','PM'] },
            who:      { type: 'array', items: { type: 'string' }, description: 'Lowercase first names only. e.g. ["boone","emily"] not ["Boone Smith"]' },
            location: { type: ['string','null'] },
          },
          required: ['title','date','time','ampm','who','location'],
        },
      },
      clarifying_question: {
        type: 'string',
        description: 'Ask this if who, what, when, or where is missing. When set, events must be empty.',
      },
      unknown_locations: { type: 'array', items: { type: 'string' } },
      ambiguous:         { type: 'array', items: { type: 'string' } },
    },
    required: ['events'],
  },
};

async function parseTextToEvents(text, image) {
  const content = [];
  if (image) {
    content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } });
  }
  content.push({ type: 'text', text: text || 'Parse all events from this image.' });
  const msg = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 2000,
    system: buildSystemPrompt(),
    tools: [PARSE_TOOL],
    tool_choice: { type: 'tool', name: 'save_events' },
    messages: [{ role: 'user', content }],
  });
  const toolUse = msg.content.find(b => b.type === 'tool_use');
  if (!toolUse) throw new Error('No tool use in response');
  return toolUse.input;
}

// ── POST /parse ───────────────────────────────────────────
app.post('/parse', async (req, res) => {
  const { text, image } = req.body;
  if (!text && !image) return res.status(400).json({ error: 'text or image is required' });
  try {
    res.json(await parseTextToEvents(text, image));
  } catch (err) {
    console.error('Parse error:', err.message);
    res.status(500).json({ error: 'Failed to parse event' });
  }
});

// ── GET /calendar.ics ─────────────────────────────────────
app.get('/calendar.ics', async (req, res) => {
  const { data, error } = await supabase
    .from('events')
    .select('*')
    .order('date', { ascending: true });
  if (error) return res.status(500).send('Error loading events');

  const cal = ical({ name: 'Mann Family Calendar', prodId: '//Mann Family//Calendar//EN', timezone: TZ });

  (data || []).forEach(ev => {
    try {
      const [hStr, mStr] = ev.time.split(':');
      let h = parseInt(hStr, 10);
      const m = parseInt(mStr, 10) || 0;
      if (ev.ampm === 'PM' && h !== 12) h += 12;
      if (ev.ampm === 'AM' && h === 12) h = 0;
      const [year, mon, day] = ev.date.split('-').map(Number);
      const start = new Date(year, mon - 1, day, h, m, 0);
      const end   = new Date(start.getTime() + 60 * 60 * 1000);
      cal.createEvent({
        id:          ev.id + '@mannfamily',
        start,
        end,
        summary:     ev.title,
        location:    ev.location || undefined,
        description: ev.who?.length ? 'Who: ' + ev.who.join(', ') : undefined,
      });
    } catch (e) {
      console.error('ICS event error:', e.message, ev);
    }
  });

  res.set({
    'Content-Type':        'text/calendar; charset=utf-8',
    'Content-Disposition': 'inline; filename="mann-family.ics"',
    'Cache-Control':       'no-cache, no-store, must-revalidate',
  });
  res.send(cal.toString());
});

// ── Gmail inbox polling ───────────────────────────────────
function stripQuotedReply(text) {
  const lines = text.split('\n');
  const result = [];
  for (const line of lines) {
    if (/^On .{10,} wrote:/.test(line.trim())) break;
    if (line.trimStart().startsWith('>')) continue;
    result.push(line);
  }
  return result.join('\n').trim();
}

async function pollGmail() {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) return;

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
    logger: false,
  });

  try {
    await client.connect();
    await client.mailboxOpen('INBOX');

    const uids = await client.search({ seen: false });
    if (!uids.length) { await client.logout(); return; }

    console.log(`Gmail poll: ${uids.length} unread message(s)`);

    for await (const msg of client.fetch(uids, { source: true })) {
      try {
        const parsed = await simpleParser(msg.source);
        const subject = parsed.subject || '';
        const rawText = parsed.text || '';
        const sender  = parsed.from?.text || 'unknown';
        const text    = stripQuotedReply([subject, rawText].filter(Boolean).join('\n')).slice(0, 4000);

        if (!text.trim()) continue;

        const result = await parseTextToEvents(text, null);
        if (!result.events?.length) {
          console.log(`Gmail: no events in "${subject}" from ${sender}`);
        } else {
          const rows = result.events.map(ev => ({
            title: ev.title, date: ev.date, time: ev.time, ampm: ev.ampm,
            who: ev.who || [], location: ev.location || null,
          }));
          const { error } = await supabase.from('events').insert(rows);
          if (error) throw error;
          console.log(`Gmail: saved ${rows.length} event(s) from ${sender}`);
        }
      } catch (err) {
        console.error('Gmail message error:', err.message);
      }
    }

    // Mark all fetched messages as read
    await client.messageFlagsAdd(uids, ['\\Seen']);
    await client.logout();
  } catch (err) {
    console.error('Gmail poll error:', err.message);
    try { await client.logout(); } catch {}
  }
}

// ── POST /check-email (manual trigger) ───────────────────
app.post('/check-email', async (req, res) => {
  try {
    await pollGmail();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Digest ────────────────────────────────────────────────
const MO_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const WD_FULL  = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function toMins(time, ap) {
  const [h, m] = (time || '0:0').split(':').map(Number);
  return ((h % 12) + (ap === 'PM' ? 12 : 0)) * 60 + (m || 0);
}

// Get current date parts in the configured timezone
function todayInTZ() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TZ, year:'numeric', month:'2-digit', day:'2-digit',
      weekday:'short', hour:'2-digit', minute:'2-digit', hour12: false,
    }).formatToParts(new Date()).map(p => [p.type, p.value])
  );
  return {
    year:  parseInt(parts.year,  10),
    month: parseInt(parts.month, 10) - 1, // 0-indexed
    day:   parseInt(parts.day,   10),
    // weekday abbreviation → 0-6
    dow: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday),
  };
}

function addDays(year, month, day, n) {
  const d = new Date(year, month, day + n);
  return d.toISOString().slice(0, 10);
}

function fmtDate(isoStr) {
  const d = new Date(isoStr + 'T12:00:00');
  return `${WD_FULL[d.getDay()]}, ${MO_SHORT[d.getMonth()]} ${d.getDate()}`;
}

function fmtShort(isoStr) {
  const d = new Date(isoStr + 'T12:00:00');
  return `${MO_SHORT[d.getMonth()]} ${d.getDate()}`;
}

// ── iMessage sending (macOS only, via AppleScript) ────────
function jsToAppleScriptStr(text) {
  return text.split('\n')
    .map(line => `"${line.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(' & (return) & ');
}

function sendIMessage(recipient, text) {
  return new Promise(resolve => {
    const msgExpr = jsToAppleScriptStr(text);
    const scriptLines = [
      'tell application "Messages"',
      '  set targetService to 1st service whose service type = iMessage',
      `  set targetBuddy to buddy "${recipient}" of targetService`,
      `  send ${msgExpr} to targetBuddy`,
      'end tell',
    ];
    const args = [];
    scriptLines.forEach(line => args.push('-e', line));
    execFile('osascript', args, (err) => {
      if (err) console.error(`iMessage to ${recipient} failed:`, err.message);
      else console.log(`iMessage sent to ${recipient}`);
      resolve(); // best-effort — never block the digest
    });
  });
}

async function sendAllIMessages(text) {
  const recipients = (process.env.IMESSAGE_RECIPIENTS || '')
    .split(',').map(r => r.trim()).filter(Boolean);
  if (!recipients.length) return;
  for (const r of recipients) await sendIMessage(r, text);
}

// ── Plain-text digest (for iMessage) ─────────────────────
function buildDigestText(heading, dateRange, byDate) {
  const header = `Mann Family — ${heading}\n${dateRange}`;
  if (!Object.keys(byDate).length) {
    return `${header}\n\nAll clear — nothing scheduled. Enjoy the free time! 🎉`;
  }
  const days = Object.entries(byDate).map(([iso, evs]) => {
    const dayLabel = fmtDate(iso);
    const lines = evs.map(ev => {
      const who = (ev.who || []).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(', ');
      const loc  = ev.location ? ` @ ${ev.location}` : '';
      const time = `${ev.time} ${ev.ampm}`;
      return `  • ${ev.title}${loc} — ${time}${who ? ` (${who})` : ''}`;
    });
    return `${dayLabel}\n${lines.join('\n')}`;
  });
  return `${header}\n\n${days.join('\n\n')}`;
}

function buildDigestHtml(heading, dateRange, byDate) {
  const baseUrl = process.env.BASE_URL || '';

  const eventCard = ev => {
    const who = (ev.who || []).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(', ');
    return `
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f7;border-radius:10px;margin-bottom:8px">
        <tr><td style="padding:14px 16px">
          <p style="margin:0;color:#0a84ff;font-size:12px;font-weight:600;letter-spacing:.02em">${ev.time} ${ev.ampm}</p>
          <p style="margin:4px 0 0;color:#000;font-size:16px;font-weight:600;line-height:1.3">${ev.title}</p>
          ${ev.location ? `<p style="margin:3px 0 0;color:#636366;font-size:13px">${ev.location}</p>` : ''}
          ${who ? `<p style="margin:3px 0 0;color:#8e8e93;font-size:12px">${who}</p>` : ''}
        </td></tr>
      </table>`;
  };

  const dayBlocks = Object.entries(byDate).map(([iso, evs]) => `
    <p style="margin:20px 0 8px;color:#8e8e93;font-size:11px;font-weight:700;letter-spacing:.07em;text-transform:uppercase">${fmtDate(iso)}</p>
    ${evs.map(eventCard).join('')}
  `).join('');

  const body = Object.keys(byDate).length
    ? dayBlocks
    : `<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f7;border-radius:10px"><tr><td style="padding:24px;text-align:center;color:#8e8e93;font-size:15px">Nothing on the schedule — enjoy the free time!</td></tr></table>`;

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">

  <!-- Header -->
  <tr><td style="background:#000;border-radius:16px 16px 0 0;padding:28px 28px 24px">
    <p style="margin:0;color:rgba(255,255,255,.5);font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Mann Family</p>
    <h1 style="margin:4px 0 0;color:#fff;font-size:28px;font-weight:700;letter-spacing:-.5px">${heading}</h1>
    <p style="margin:6px 0 0;color:rgba(255,255,255,.5);font-size:14px">${dateRange}</p>
  </td></tr>

  <!-- Body -->
  <tr><td style="background:#fff;border-radius:0 0 16px 16px;padding:8px 28px 24px">
    ${body}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;border-top:1px solid #e5e5ea"><tr><td style="padding-top:16px">
      <p style="margin:0;color:#aeaeb2;font-size:12px">
        ${baseUrl ? `<a href="webcal://${baseUrl.replace(/^https?:\/\//,'')}/calendar.ics" style="color:#0a84ff;text-decoration:none">Subscribe to calendar</a> &nbsp;·&nbsp; ` : ''}
        Mann Family Calendar
      </p>
    </td></tr></table>
  </td></tr>

</table>
</td></tr></table>
</body></html>`;
}

async function sendDigest(type) {
  const emails = (process.env.DIGEST_EMAILS || '').split(',').map(e => e.trim()).filter(Boolean);
  if (!emails.length) { console.log('DIGEST_EMAILS not set — skipping'); return; }
  if (!resend)         { console.log('RESEND_API_KEY not set — skipping'); return; }

  const { year, month, day, dow } = todayInTZ();
  let startISO, endISO, heading, dateRange;

  if (type === 'weekend') {
    // Friday trigger → this Sat + Sun
    const dToSat = (6 - dow + 7) % 7 || 7;
    startISO  = addDays(year, month, day, dToSat);
    endISO    = addDays(year, month, day, dToSat + 1);
    heading   = 'This Weekend';
    dateRange = `${fmtShort(startISO)} – ${fmtShort(endISO)}`;
  } else {
    // Sunday trigger → Mon–Sun
    startISO  = addDays(year, month, day, 1);
    endISO    = addDays(year, month, day, 7);
    heading   = 'This Week';
    dateRange = `${fmtShort(startISO)} – ${fmtShort(endISO)}`;
  }

  console.log(`Digest [${type}]: querying ${startISO} → ${endISO} (today dow=${dow})`);

  const { data, error } = await supabase
    .from('events')
    .select('*')
    .gte('date', startISO)
    .lte('date', endISO)
    .order('date', { ascending: true })
    .order('time', { ascending: true });

  if (error) { console.error('Digest query error:', error.message); return; }
  console.log(`Digest [${type}]: ${data?.length ?? 0} event(s) found`);

  const byDate = {};
  (data || []).forEach(ev => {
    if (!byDate[ev.date]) byDate[ev.date] = [];
    byDate[ev.date].push(ev);
  });
  Object.values(byDate).forEach(g => g.sort((a, b) => toMins(a.time, a.ampm) - toMins(b.time, b.ampm)));

  const text    = buildDigestText(heading, dateRange, byDate);
  const html    = buildDigestHtml(heading, dateRange, byDate);
  const subject = `Mann Family — ${heading}`;

  // Email (Resend)
  if (resend && emails.length) {
    try {
      const from = process.env.FROM_EMAIL || 'Mann Family <calendar@mannfamily.app>';
      await resend.emails.send({ from, to: emails, subject, html });
      console.log(`${type} digest email sent to ${emails.join(', ')}`);
    } catch (err) {
      console.error('Resend error:', err.message);
    }
  }

  // iMessage
  await sendAllIMessages(text);
}

// ── POST /send-digest (manual test trigger) ───────────────
app.post('/send-digest', async (req, res) => {
  const type = req.body?.type || 'week';
  if (!['weekend', 'week'].includes(type)) {
    return res.status(400).json({ error: 'type must be weekend or week' });
  }
  try {
    await sendDigest(type);
    res.json({ ok: true, type });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Cron endpoints (called by Vercel cron or externally) ──
app.get('/api/cron/check-email', async (req, res) => {
  try { await pollGmail(); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/cron/weekend-digest', async (req, res) => {
  try { await sendDigest('weekend'); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/cron/week-digest', async (req, res) => {
  try { await sendDigest('week'); res.json({ ok: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Start (local only) ────────────────────────────────────
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Mann Family server running → http://localhost:${PORT}`);
    const cron = require('node-cron');
    cron.schedule('*/5 * * * *', () => pollGmail().catch(console.error));
    cron.schedule('0 18 * * 5', () => sendDigest('weekend').catch(console.error), { timezone: TZ });
    cron.schedule('0 18 * * 0', () => sendDigest('week').catch(console.error), { timezone: TZ });
  });
}

module.exports = app;
