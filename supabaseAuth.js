
import {
  initAuthCreds,
  BufferJSON,
  proto
} from "@whiskeysockets/baileys";

import { createClient } from "@supabase/supabase-js";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes
} from "crypto";

const supabaseUrl = process.env.SUPABASE_URL;

const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY;

const encryptionKey = Buffer.from(
  process.env.SESSION_ENCRYPTION_KEY || "",
  "base64"
);

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing Supabase environment variables");
}

if (encryptionKey.length !== 32) {
  throw new Error(
    "SESSION_ENCRYPTION_KEY must be a valid 32-byte base64 key"
  );
}

const supabase = createClient(supabaseUrl, supabaseKey);

function encrypt(value) {
  const iv = randomBytes(12);

  const cipher = createCipheriv(
    "aes-256-gcm",
    encryptionKey,
    iv
  );

  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final()
  ]);

  return {
    __encrypted: true,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: encrypted.toString("base64")
  };
}

function decrypt(value) {
  if (!value?.__encrypted) {
    // Supports existing credentials stored before encryption.
    return value;
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey,
    Buffer.from(value.iv, "base64")
  );

  decipher.setAuthTag(Buffer.from(value.tag, "base64"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(value.data, "base64")),
    decipher.final()
  ]);

  return JSON.parse(decrypted.toString("utf8"));
}

export async function useSupabaseAuthState(sessionId) {
  const writeData = async (key, value) => {
    const serialized = JSON.parse(
      JSON.stringify(value, BufferJSON.replacer)
    );

    const { error } = await supabase
      .from("baileys_auth")
      .upsert(
        {
          session_id: sessionId,
          key,
          value: encrypt(serialized)
        },
        { onConflict: "session_id,key" }
      );

    if (error) throw error;
  };

  const readData = async (key) => {
    const { data, error } = await supabase
      .from("baileys_auth")
      .select("value")
      .eq("session_id", sessionId)
      .eq("key", key)
      .maybeSingle();

    if (error) throw error;
    if (!data) return null;

    const decrypted = decrypt(data.value);

    return JSON.parse(
      JSON.stringify(decrypted),
      BufferJSON.reviver
    );
  };

  const removeData = async (key) => {
    const { error } = await supabase
      .from("baileys_auth")
      .delete()
      .eq("session_id", sessionId)
      .eq("key", key);

    if (error) throw error;
  };

  const creds = (await readData("creds")) || initAuthCreds();

  const keys = {
    get: async (type, ids) => {
      const result = {};

      await Promise.all(
        ids.map(async (id) => {
          let value = await readData(`${type}-${id}`);

          if (type === "app-state-sync-key" && value) {
            value =
              proto.Message.AppStateSyncKeyData.fromObject(value);
          }

          if (value) result[id] = value;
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

          tasks.push(
            value
              ? writeData(key, value)
              : removeData(key)
          );
        }
      }

      await Promise.all(tasks);
    }
  };

  return {
    state: { creds, keys },
    saveCreds: async () => writeData("creds", creds)
  };
}
