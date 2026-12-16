
import {
  initAuthCreds,
  BufferJSON,
  proto
} from "@whiskeysockets/baileys";

import {
  createClient
} from "@supabase/supabase-js";

const supabaseUrl =
  process.env.SUPABASE_URL;

const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    "Missing Supabase environment variables"
  );
}

const supabase = createClient(
  supabaseUrl,
  supabaseKey
);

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
          value: serialized
        },
        {
          onConflict: "session_id,key"
        }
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

    return JSON.parse(
      JSON.stringify(data.value),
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

  const creds =
    (await readData("creds")) ||
    initAuthCreds();

  const keys = {
    get: async (type, ids) => {
      const result = {};

      await Promise.all(
        ids.map(async (id) => {
          let value = await readData(
            `${type}-${id}`
          );

          if (
            type === "app-state-sync-key" &&
            value
          ) {
            value =
              proto.Message.AppStateSyncKeyData.fromObject(
                value
              );
          }

          if (value) {
            result[id] = value;
          }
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
    state: {
      creds,
      keys
    },

    saveCreds: async () => {
      await writeData("creds", creds);
    }
  };
}

// Clear only the requested WhatsApp authentication session.
export async function clearSupabaseAuthState(sessionId) {

  const { error } = await supabase
    .from("baileys_auth")
    .delete()
    .eq("session_id", sessionId);

  if (error) {
    throw error;
  }

  console.log(
    `WhatsApp authentication session ${sessionId} cleared.`
  );
}
