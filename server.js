import express from 'express';
import cors from 'cors';
import pino from 'pino';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import { createClient } from '@supabase/supabase-js';

const app = express();
app.use(cors()); // Allow requests from your Cloudflare Pages URL
app.use(express.json());

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

let sock = null;
let connectionStatus = 'Not connected';

async function startWhatsApp(phoneNumber = null) {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false
  });

  sock.ev.on('creds.update', saveCreds);

  // Request 8-digit pairing code if not yet registered
  if (!sock.authState.creds.registered && phoneNumber) {
    const cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(cleanNumber);
        console.log('Pairing Code:', code);
      } catch (err) {
        console.error('Pairing error:', err);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      connectionStatus = 'Connected';
      console.log('CLASSIC NEHY BOT is connected!');
    } else if (connection === 'close') {
      connectionStatus = 'Not connected';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode !== DisconnectReason.loggedOut) {
        startWhatsApp();
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      if (msg.key.fromMe || !msg.message) continue;
      const text =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '';

      if (text === '.ping') {
        await sock.sendMessage(msg.key.remoteJid, {
          text: 'Pong! CLASSIC NEHY BOT is online.'
        });
      }
    }
  });
}

// Health check & status endpoint for your frontend
app.get('/status', (req, res) => {
  res.json({ status: connectionStatus });
});

// Endpoint called by your Cloudflare frontend to get a pairing code
app.post('/pair', async (req, res) => {
  const { phoneNumber } = req.body;
  if (!phoneNumber) {
    return res.status(400).json({ error: 'Phone number with country code is required' });
  }
  try {
    await startWhatsApp(phoneNumber);
    const cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
    await new Promise((r) => setTimeout(r, 3000));
    const code = await sock.requestPairingCode(cleanNumber);
    res.json({ pairingCode: code });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
