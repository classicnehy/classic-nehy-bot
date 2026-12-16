
import {
  initAuthCreds,
  BufferJSON,
  proto
} from "@whiskeysockets/baileys";

import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing Supabase environment variables.");
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false
  }
});

function validateSessionId(sessionId) {
  if (
    typeof sessionId !== "string" ||
    !sessionId.startsWith("unilink-")
  ) {
    throw new TypeError(
      "Invalid WhatsApp session ID. Expected a unilink-userId string."
    );
  }
  return sessionId;
}

function serialize(value) {
  return JSON.parse(JSON.stringify(value, BufferJSON.replacer));
}

function deserialize(value) {
  return JSON.parse(JSON.stringify(value), BufferJSON.reviver);
}

export async function useSupabaseAuthState(rawSessionId) {
  const sessionId = validateSessionId(rawSessionId);

  const readData = async (key) => {
    const { data, error } = await supabase
      .from("baileys_auth")
      .select("value")
      .eq("session_id", sessionId)
      .eq("key", key)
      .maybeSingle();

    if (error) throw error;
    return data ? deserialize(data.value) : null;
  };

  const writeData = async (key, value) => {
    const serialized = serialize(value);

    const { error } = await supabase
      .from("baileys_auth")
      .upsert(
        {
          session_id: sessionId,
          key,
          value: serialized
        },
        { onConflict: "session_id,key" }
      );

    if (error) throw error;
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

      await Promise.all(ids.map(async (id) => {
        const value = await readData(`${type}-${id}`);

        if (value) {
          result[id] =
            type === "app-state-sync-key"
              ? proto.Message.AppStateSyncKeyData.create(value)
              : value;
        }
      }));

      return result;
    },

    set: async (data) => {
      const tasks = [];

      for (const category in data) {
        for (const id in data[category]) {
          const value = data[category][id];
          const key = `${category}-${id}`;

          tasks.push(
            value ? writeData(key, value) : removeData(key)
          );
        }
      }

      await Promise.all(tasks);
    }
  };

  return {
    state: { creds, keys },
    saveCreds: () => writeData("creds", creds)
  };
}

export async function clearSupabaseAuthState(rawSessionId) {
  const sessionId = validateSessionId(rawSessionId);

  const { error } = await supabase
    .from("baileys_auth")
    .delete()
    .eq("session_id", sessionId);

  if (error) throw error;

  console.log("WhatsApp session cleared:", sessionId);
}
