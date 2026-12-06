import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

const makeWASocket = baileys.default || baileys.makeWASocket;
const {
  DisconnectReason,
  useMultiFileAuthState,
  BufferJSON,
  Browsers,
  fetchLatestBaileysVersion
} = baileys;

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const supabase =
  SUPABASE_URL && SUPABASE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

const logger = pino({ level: "silent" });
let sock = null;
let botStatus = "Not connected";
let latestQrDataUrl = null;

async function saveSessionToSupabase() {
  if (!supabase) return;
  try {
    const fs = await import("fs");
    if (!fs.existsSync("./auth_info/creds.json")) return;
    const raw = fs.readFileSync("./auth_info/creds.json", "utf-8");
    await supabase.from("whatsapp_sessions").upsert({
      id: "creds",
      data: JSON.parse(raw),
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.error("Failed to backup creds to Supabase:", e.message);
  }
}

async function restoreSessionFromSupabase() {
  if (!supabase) return false;
  try {
    const fs = await import("fs");
    const { data } = await supabase
      .from("whatsapp_sessions")
      .select("data")
      .eq("id", "creds")
      .maybeSingle();
    if (!data?.data) return false;
    fs.mkdirSync("./auth_info", { recursive: true });
    fs.writeFileSync("./auth_info/creds.json", JSON.stringify(data.data));
    return true;
  } catch {
    return false;
  }
}

async function startWhatsApp(resetSession = false) {
  if (sock) {
    try {
      sock.ev.removeAllListeners();
      sock.end(undefined);
    } catch {}
    sock = null;
  }

  const fs = await import("fs");
  if (resetSession) {
    fs.rmSync("./auth_info", { recursive: true, force: true });
    if (supabase) {
      await supabase.from("whatsapp_sessions").delete().neq("id", "");
    }
  }

  const { state, saveCreds } = await useMultiFileAuthState("./auth_info");
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.ubuntu("Chrome"),
    printQRInTerminal: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000
  });

  sock.ev.on("creds.update", async () => {
    await saveCreds();
    await saveSessionToSupabase();
  });

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQrDataUrl = await QRCode.toDataURL(qr);
    }

    if (connection === "open") {
      botStatus = "Connected";
      latestQrDataUrl = null;
      await saveSessionToSupabase();
      console.log("CLASSIC NEHY BOT connected to WhatsApp!");
    } else if (connection === "close") {
      botStatus = "Not connected";
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      console.log("Closed with code:", statusCode);

      if (statusCode === DisconnectReason.loggedOut) {
        fs.rmSync("./auth_info", { recursive: true, force: true });
        if (supabase) {
          await supabase.from("whatsapp_sessions").delete().neq("id", "");
        }
        sock = null;
      } else if (statusCode === DisconnectReason.restartRequired) {
        startWhatsApp(false);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      if (msg.key.fromMe || !msg.message) continue;
      const text =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        "";

      if (text.trim().toLowerCase() === ".ping") {
        await sock.sendMessage(msg.key.remoteJid, {
          text: "Pong! CLASSIC NEHY BOT is online."
        });
      }
    }
  });
}

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "online",
    service: "CLASSIC NEHY BOT Backend",
    whatsapp: botStatus,
    supabaseConfigured: Boolean(supabase)
  });
});

app.post("/pair", async (req, res) => {
  const { phoneNumber } = req.body;
  if (!phoneNumber) {
    return res.status(400).json({ error: "Phone number with country code is required" });
  }

  try {
    botStatus = "Pairing...";
    await startWhatsApp(true);
    const cleanNumber = phoneNumber.replace(/[^0-9]/g, "");
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const code = await sock.requestPairingCode(cleanNumber);
    res.status(200).json({ pairingCode: code, qr: latestQrDataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Backend running on port ${PORT}`);
  const restored = await restoreSessionFromSupabase();
  if (restored) startWhatsApp(false);
});
