const { initAuthCreds, BufferJSON } = require('@whiskeysockets/baileys');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

async function useSupabaseAuthState(sessionId) {
  const writeData = async (key, data) => {
    const serialized = JSON.parse(JSON.stringify(data, BufferJSON.replacer));
    await supabase.from('baileys_auth').upsert({
      session_id: sessionId,
      key,
      value: serialized,
    });
  };

  const readData = async (key) => {
    const { data } = await supabase
      .from('baileys_auth')
      .select('value')
      .eq('session_id', sessionId)
      .eq('key', key)
      .single();
    if (!data) return null;
    return JSON.parse(JSON.stringify(data.value), BufferJSON.reviver);
  };

  const removeData = async (key) => {
    await supabase
      .from('baileys_auth')
      .delete()
      .eq('session_id', sessionId)
      .eq('key', key);
  };

  const creds = (await readData('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          for (const id of ids) {
            const val = await readData(`${type}-${id}`);
            if (val) data[id] = val;
          }
          return data;
        },
        set: async (data) => {
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              if (value) await writeData(key, value);
              else await removeData(key);
            }
          }
        },
      },
    },
    saveCreds: () => writeData('creds', creds),
  };
}

module.exports = { useSupabaseAuthState };
