/**
 * Discord Moderation Bot
 * Made by zeiteron
 */

const reply = (content, embed = null) => Response.json({
  type: 4,
  data: { 
    content, 
    embeds: embed ? [embed] : [] 
  }
});

async function discordRequest(endpoint, env, method = 'GET', body = null) {
  const url = `https://discord.com/api/v10/${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: { 
      Authorization: `Bot ${env.DISCORD_TOKEN}`, 
      'Content-Type': 'application/json' 
    },
    body: body ? JSON.stringify(body) : null
  });
  return res;
}

async function sendEmbedToDM(userId, env, embed) {
  try {
    const channelRes = await discordRequest('users/@me/channels', env, 'POST', { recipient_id: userId });
    const channel = await channelRes.json();
    
    if (channel.id) {
      // Add attribution to DM
      embed.footer = { text: "Made by zeiteron" };
      await discordRequest(`channels/${channel.id}/messages`, env, 'POST', { embeds: [embed] });
      return true;
    }
  } catch (e) {
    console.error("Failed to send DM:", e);
  }
  return false;
}

async function verifySignature(request, publicKeyHex) {
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');
  const body = await request.clone().text();
  if (!signature || !timestamp || !publicKeyHex) return false;
  try {
    const hexToUint8 = (hex) => new Uint8Array(hex.match(/.{1,2}/g).map(val => parseInt(val, 16)));
    const key = await crypto.subtle.importKey('raw', hexToUint8(publicKeyHex), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hexToUint8(signature), new TextEncoder().encode(timestamp + body));
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('Not Found', { status: 404 });
    if (!await verifySignature(request, env.DISCORD_PUBLIC_KEY)) return new Response('Invalid signature', { status: 401 });

    const interaction = await request.json();
    if (interaction.type === 1) return Response.json({ type: 1 });

    if (interaction.type === 2) {
      const { name, options } = interaction.data;
      const guildId = interaction.guild_id;
      const modId = interaction.member.user.id;
      const channelId = interaction.channel_id;

      if (name === 'ban') {
        const targetId = options[0].value;
        const reason = options[1].value;

        await sendEmbedToDM(targetId, env, {
          title: "🔴 You have been banned",
          description: `You were banned from the server.`,
          fields: [{ name: "Reason", value: reason }],
          color: 0xff0000,
          timestamp: new Date().toISOString()
        });

        await discordRequest(`guilds/${guildId}/bans/${targetId}`, env, 'PUT', { reason });
        
        return reply(null, {
          title: "🔨 User Banned",
          fields: [
            { name: "Moderator", value: `<@${modId}>`, inline: true },
            { name: "Target", value: `<@${targetId}>`, inline: true },
            { name: "Reason", value: reason }
          ],
          footer: { text: "Made by zeiteron" },
          color: 0xff0000
        });
      }

      if (name === 'mute') {
        const targetId = options[0].value;
        const duration = options[1].value;
        const reason = options[2].value;

        await sendEmbedToDM(targetId, env, {
          title: "⏳ You have been muted",
          description: `Your communication privileges have been temporarily suspended.`,
          fields: [
            { name: "Duration", value: `${duration} min.`, inline: true },
            { name: "Reason", value: reason, inline: true }
          ],
          color: 0xffff00
        });

        const until = new Date(Date.now() + duration * 60000).toISOString();
        await discordRequest(`guilds/${guildId}/members/${targetId}`, env, 'PATCH', { communication_disabled_until: until });

        return reply(null, {
          title: "🔇 Timeout (Mute)",
          fields: [
            { name: "Moderator", value: `<@${modId}>`, inline: true },
            { name: "Target", value: `<@${targetId}>`, inline: true },
            { name: "Duration", value: `${duration} min.`, inline: true },
            { name: "Reason", value: reason }
          ],
          footer: { text: "Made by zeiteron" },
          color: 0xffff00
        });
      }

      if (name === 'warn') {
        const targetId = options[0].value;
        const reason = options[1].value;
        const kvKey = `warns_${guildId}_${targetId}`;
        
        let count = parseInt(await env.MODERATION_DB.get(kvKey) || '0') + 1;

        await sendEmbedToDM(targetId, env, {
          title: "⚠️ You received a warning",
          fields: [
            { name: "Reason", value: reason },
            { name: "Status", value: `${count}/3` }
          ],
          footer: { text: "Reaching 3 warnings will result in an automatic ban." },
          color: 0xffa500
        });

        if (count >= 3) {
          await env.MODERATION_DB.delete(kvKey);
          await discordRequest(`guilds/${guildId}/bans/${targetId}`, env, 'PUT', { reason: 'Auto-ban: 3/3 warnings' });
          return reply(`🚨 <@${targetId}> reached 3/3 warnings and has been banned.`);
        }
        
        await env.MODERATION_DB.put(kvKey, count.toString());
        return reply(null, {
          title: "⚠️ Warning Issued",
          fields: [
            { name: "Moderator", value: `<@${modId}>`, inline: true },
            { name: "Target", value: `<@${targetId}>`, inline: true },
            { name: "Status", value: `${count}/3`, inline: true },
            { name: "Reason", value: reason }
          ],
          footer: { text: "Made by zeiteron" },
          color: 0xffa500
        });
      }

      if (name === 'delete') {
        const amount = options?.find(o => o.name === 'amount')?.value || 50;
        const userFilter = options?.find(o => o.name === 'user')?.value;

        const messagesRes = await discordRequest(`channels/${channelId}/messages?limit=100`, env);
        const messages = await messagesRes.json();
        
        let toDelete = userFilter 
          ? messages.filter(m => m.author.id === userFilter).slice(0, amount).map(m => m.id)
          : messages.slice(0, amount).map(m => m.id);

        if (toDelete.length > 0) {
          await discordRequest(`channels/${channelId}/messages/bulk-delete`, env, 'POST', { messages: toDelete });
          return reply(`✅ Deleted ${toDelete.length} messages. \n*System by zeiteron*`);
        }
        return reply("Nothing to delete.");
      }
    }

    return new Response('OK', { status: 200 });
  }
};
