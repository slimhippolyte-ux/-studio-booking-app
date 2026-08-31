/* Studio booking server — deliberately zero external dependencies.
   Just `node server.js`. Uses only Node's built-in http/fs modules and
   the global fetch (Node 18+) for the WhatsApp API call. */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// ---------------------------------------------------------------------
// Minimal .env loader (so you don't need the `dotenv` package). Real
// environment variables set by your host always win over .env values.
// ---------------------------------------------------------------------
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CONFIG_PATH = path.join(__dirname, 'config.json');
const BOOKINGS_PATH = path.join(__dirname, 'data', 'bookings.json');

function loadJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { return fallback; }
}
function getConfig() {
  return loadJson(CONFIG_PATH, {});
}

// Read-modify-write queue so two requests landing at the same instant
// can't both claim the same slot.
let writeQueue = Promise.resolve();
function withBookingsLock(fn) {
  const run = writeQueue.then(async () => {
    const bookings = loadJson(BOOKINGS_PATH, []);
    return fn(bookings);
  });
  writeQueue = run.catch(() => {});
  return run;
}
async function saveBookings(bookings) {
  await fsp.mkdir(path.dirname(BOOKINGS_PATH), { recursive: true });
  await fsp.writeFile(BOOKINGS_PATH, JSON.stringify(bookings, null, 2));
}

function slotsForDate(dateStr, cfg) {
  const date = new Date(dateStr + 'T00:00:00');
  if (isNaN(date.getTime())) return [];
  const day = cfg.schedule ? cfg.schedule[date.getDay()] : null;
  if (!day) return [];
  const [oh, om] = day.open.split(':').map(Number);
  const [ch, cm] = day.close.split(':').map(Number);
  const start = new Date(date); start.setHours(oh, om, 0, 0);
  const end = new Date(date); end.setHours(ch, cm, 0, 0);
  const interval = cfg.slotIntervalMinutes || 45;
  const now = new Date();
  const out = [];
  let cur = new Date(start);
  while (cur < end) {
    if (cur > now) out.push(cur.toTimeString().slice(0, 5));
    cur = new Date(cur.getTime() + interval * 60000);
  }
  return out;
}

function fmtDateLong(dateStr) {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
  });
}
function fmtTime12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

// ---------------------------------------------------------------------
// WhatsApp Business Cloud API (Meta) — sends a free-form text message.
//
// IMPORTANT: Meta only allows free-form text to a number that has
// messaged your business WhatsApp within the last 24 hours. A client
// booking for the first time usually hasn't, so this can be rejected.
// For reliable first-contact delivery, create an approved message
// template in Meta Business Manager and send type "template" instead
// — see the commented example below.
// ---------------------------------------------------------------------
async function sendWhatsAppMessage(to, body) {
  const digits = String(to || '').replace(/[^0-9]/g, '');
  if (!digits) throw new Error('No phone number to send to');
  if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) {
    throw new Error('WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID not configured');
  }

  const url = `https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  const payload = {
    messaging_product: 'whatsapp',
    to: digits,
    type: 'text',
    text: { body }
  };

  /* Template alternative (uncomment and adapt once a template is
     approved in Meta Business Manager > WhatsApp Manager > Templates):

  const payload = {
    messaging_product: 'whatsapp',
    to: digits,
    type: 'template',
    template: {
      name: 'booking_confirmation',
      language: { code: 'en_US' },
      components: [{
        type: 'body',
        parameters: [
          { type: 'text', text: service },
          { type: 'text', text: dateLong },
          { type: 'text', text: timeLabel }
        ]
      }]
    }
  };
  */

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data?.error?.message || `WhatsApp API error (${resp.status})`);
  return data;
}

// ---------------------------------------------------------------------
// Tiny request helpers
// ---------------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 1e6) req.destroy(); // 1MB safety cap
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};
async function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[\/\\])+/, ''); // basic traversal guard
  const fullPath = path.join(PUBLIC_DIR, filePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  try {
    const data = await fsp.readFile(fullPath);
    const ext = path.extname(fullPath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

// ---------------------------------------------------------------------
// API route handlers
// ---------------------------------------------------------------------
function handleSchedule(req, res) {
  const cfg = getConfig();
  sendJson(res, 200, {
    schedule: cfg.schedule || {},
    slotIntervalMinutes: cfg.slotIntervalMinutes || 45,
    daysAhead: cfg.daysAhead || 21
  });
}

function handleAvailability(req, res, query) {
  const date = query.get('date');
  if (!date) return sendJson(res, 400, { error: 'date is required (YYYY-MM-DD)' });

  const cfg = getConfig();
  const allSlots = slotsForDate(date, cfg);
  const bookings = loadJson(BOOKINGS_PATH, []);
  const taken = new Set(bookings.filter(b => b.date === date).map(b => b.time));

  sendJson(res, 200, {
    date,
    slots: allSlots.map(t => ({ time: t, available: !taken.has(t) }))
  });
}

async function handleCreateBooking(req, res) {
  let body;
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: 'Invalid JSON body' }); }

  const { date, time, service, name, phone, notes } = body || {};
  if (!date || !time || !service || !name || !phone) {
    return sendJson(res, 400, { error: 'date, time, service, name and phone are required' });
  }

  const cfg = getConfig();
  const validSlots = slotsForDate(date, cfg);
  if (!validSlots.includes(time)) {
    return sendJson(res, 400, { error: 'That time is not a bookable slot' });
  }

  let outcome;
  try {
    outcome = await withBookingsLock(async (bookings) => {
      const clash = bookings.some(b => b.date === date && b.time === time);
      if (clash) return { conflict: true };
      const ticketNo = (cfg.ticketNumberStart || 100) + bookings.length;
      const entry = {
        id: ticketNo, date, time, service, name, phone,
        notes: notes || '', createdAt: new Date().toISOString()
      };
      bookings.push(entry);
      await saveBookings(bookings);
      return { conflict: false, entry };
    });
  } catch (err) {
    console.error('Booking save failed:', err);
    return sendJson(res, 500, { error: 'Could not save the booking. Try again.' });
  }

  if (outcome.conflict) {
    return sendJson(res, 409, { error: 'That slot was just booked by someone else. Pick another time.' });
  }

  const entry = outcome.entry;
  const dateLong = fmtDateLong(entry.date);
  const timeLabel = fmtTime12(entry.time);

  const ownerMessage =
    `New booking:\n` +
    `Service: ${entry.service}\n` +
    `Date: ${dateLong}\n` +
    `Time: ${timeLabel}\n` +
    `Client: ${entry.name}\n` +
    `Phone: ${entry.phone}\n` +
    (entry.notes ? `Notes: ${entry.notes}\n` : '') +
    `Ticket #${entry.id}`;

  const clientMessage =
    `Your appointment at ${cfg.businessName || 'the studio'} is confirmed.\n` +
    `Service: ${entry.service}\n` +
    `Date: ${dateLong}\n` +
    `Time: ${timeLabel}\n` +
    `Ticket #${entry.id}\n` +
    `See you then!`;

  const [ownerResult, clientResult] = await Promise.allSettled([
    sendWhatsAppMessage(process.env.OWNER_WHATSAPP_NUMBER, ownerMessage),
    sendWhatsAppMessage(entry.phone, clientMessage)
  ]);

  if (ownerResult.status === 'rejected') console.error('Owner WhatsApp send failed:', ownerResult.reason?.message);
  if (clientResult.status === 'rejected') console.error('Client WhatsApp send failed:', clientResult.reason?.message);

  sendJson(res, 200, {
    success: true,
    ticketNo: entry.id,
    dateLong,
    timeLabel,
    notifications: {
      owner: ownerResult.status === 'fulfilled' ? 'sent' : 'failed',
      client: clientResult.status === 'fulfilled' ? 'sent' : 'failed'
    }
  });
}

// ---------------------------------------------------------------------
// Server / router
// ---------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const { pathname, searchParams } = url;

    if (pathname === '/api/schedule' && req.method === 'GET') {
      return handleSchedule(req, res);
    }
    if (pathname === '/api/availability' && req.method === 'GET') {
      return handleAvailability(req, res, searchParams);
    }
    if (pathname === '/api/bookings' && req.method === 'POST') {
      return await handleCreateBooking(req, res);
    }
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET') {
      return await serveStatic(req, res, pathname);
    }
    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('Unhandled server error:', err);
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Studio booking server running at http://localhost:${PORT}`);
});
