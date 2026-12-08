'use strict';

const { Client, GatewayIntentBits, Events, MessageFlags } = require('discord.js');

async function startInvites(access) {
 const token = process.env.ASIRA_INVITE_DISCORD_TOKEN;
 const owner = process.env.ASIRA_INVITE_DISCORD_OWNER_ID;
 if (!token || !/^\d{17,20}$/.test(owner || '')) throw new Error('ASIRA_INVITE_DISCORD_TOKEN と ASIRA_INVITE_DISCORD_OWNER_ID を設定してください');
 const client = new Client({ intents: [GatewayIntentBits.Guilds] });
 client.once(Events.ClientReady, () => {
  const commands = ['createsigncode', 'csc'].map(name => ({
   name, description: 'Issue a single-use Asira invite',
   options: [{ type: 3, name: 'userid', description: 'Account ID', required: true }],
  }));
  client.application.commands.set(commands).catch(error => console.error('Invite commands:', error.code || error.name));
 });
 client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isChatInputCommand()) return;
  let content = 'この操作はオーナー専用です';
  if (interaction.user.id === owner && ['createsigncode', 'csc'].includes(interaction.commandName)) {
   try {
    const account = interaction.options.getString('userid', true);
    content = account.toLowerCase() === 'asira' ? '管理者IDのコードは管理EXEから発行してください' : access.issue(account, 'owner-discord').code;
   }
   catch (error) { content = error.status ? error.message : 'コードを発行できませんでした'; }
  }
  await interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
 });
 await client.login(token);
 return client;
}

module.exports = { startInvites };
