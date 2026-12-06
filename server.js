import express from "express";
import cors from "cors";
import pino from "pino";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

const makeWASocket = baileys.default || baileys.makeWASocket;
const {
  DisconnectReason,
  initAuthCreds,
  BufferJSON,
  proto,
  fetchLatestBaileysVersion,
  Browsers,
  makeCacheableSignalKeyStore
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

async function useSupabaseAuthState() {
  const writeData = async (data, id) => {
    if (!supabase) return;
    const serialized = JSON.parse(JSON.stringify(data, BufferJSON.replacer));
    await supabase
      .from("whatsapp_sessions")
      .upsert({ id, data: serialized, updated_at: new Date().toISOString() });
  };

  const readData = async (id) => {
    if (!supabase) return null;
    const { data } = await supabase
      .from("whatsapp_sessions")
      .select("data")
      .eq("id", id)
      .maybeSingle();
    if (!data) return null;
    return JSON.parse(JSON.stringify(data.data), BufferJSON.reviver);
  };

  const removeData = async (id) => {
    if (!supabase) return;
    await supabase.from("whatsapp_sessions").delete().eq("id", id);
  };

  const creds = (await readData("creds")) || initAuthCreds();

  return {
    state: {
      creds,
      keys: makeCacheableSignalKeyStore(
        {
          get: async (type, ids) => {
            const result = {};
            await Promise.all(
              ids.map(async (id) => {
                let value = await readData(`${type}-${id}`);
                if (type === "app-state-sync-key" && value) {
                  value = proto.Message.AppStateSyncKeyData.fromObject(value);
                }
                result[id] = value;
              })
            );
            return result;
          },
          set: async (data) => {
            const tasks = [];
            for (const category in data) {
              for (const id in data[category]) {
                const value = data[category][id];
                const key = `${category}-${id}`;
                tasks.push(value ? writeData(value, key) : removeData(key));
              }
            }
            await Promise.all(tasks);
          }
        },
        logger
      )
    },
    saveCreds: () => writeData(creds, "creds")
  };
}

async function startWhatsApp(resetSession = false) {
  if (sock) {
    try {
      sock.ev.removeAllListeners();
      sock.end(undefined);
    } catch {}
    sock = null;
  }

  if (resetSession && supabase) {
    await supabase.from("whatsapp_sessions").delete().neq("id", "");
  }

  const { state, saveCreds } = await useSupabaseAuthState();
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.ubuntu("Chrome"),
    printQRInTerminal: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 25000,
    syncFullHistory: false
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
    if (connection === "open") {
      botStatus = "Connected";
      console.log("CLASSIC NEHY BOT connected to WhatsApp!");
    } else if (connection === "close") {
      botStatus = "Not connected";
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      console.log("Connection closed, code:", statusCode);

      if (statusCode === DisconnectReason.loggedOut) {
        if (supabase) {
          await supabase.from("whatsapp_sessions").delete().neq("id", "");
        }
        sock = null;
      } else if (statusCode === DisconnectReason.restartRequired) {
        // WhatsApp always triggers a 515 restart right after pairing!
        console.log("Restart required after pairing — reconnecting...");
        startWhatsApp(false);
      } else {
        setTimeout(() => startWhatsApp(false), 3000);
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
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const code = await sock.requestPairingCode(cleanNumber);
    res.status(200).json({ pairingCode: code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Backend running on port ${PORT}`);
  if (!supabase) return;
  try {
    const { data } = await supabase
      .from("whatsapp_sessions")
      .select("id")
      .eq("id", "creds")
      .maybeSingle();
    if (data) startWhatsApp(false);
  } catch (e) {
    console.error("Session check skipped:", e.message);
  }
});
