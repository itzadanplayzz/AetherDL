// AFK Bot — cuma 2 command: /join (masuk VC dan diam) dan /dc (keluar VC).
// Token + guild test di .env (mode 600, jangan di-commit).
require('dotenv').config();
const { Client, GatewayIntentBits, SlashCommandBuilder, REST, Routes } = require('discord.js');
const { joinVoiceChannel, getVoiceConnection, VoiceConnectionStatus } = require('@discordjs/voice');

const TOKEN = process.env.BOT_TOKEN;
const TEST_GUILD_ID = process.env.TEST_GUILD_ID; // 1546177569118752819 (testing)
if (!TOKEN) { console.error('BOT_TOKEN kosong di .env'); process.exit(1); }

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const commands = [
  new SlashCommandBuilder().setName('join').setDescription('Bot join VC kamu dan diam (AFK).'),
  new SlashCommandBuilder().setName('dc').setDescription('Bot disconnect dari VC.'),
].map(c => c.toJSON());

client.once('clientReady', async () => {
  console.log(`AFK Bot Online: ${client.user.tag}`);
  // Daftarkan command cuma di guild testing (muncul instan, bukan global).
  if (TEST_GUILD_ID) {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(client.user.id, TEST_GUILD_ID), { body: commands });
    console.log(`Slash command /join dan /dc terdaftar di guild ${TEST_GUILD_ID}`);
  } else {
    console.log('TEST_GUILD_ID kosong — command tidak didaftarkan.');
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === 'join') {
      const member = interaction.member;
      const voiceChannel = member?.voice?.channel;
      if (!voiceChannel) {
        await interaction.reply({ content: 'Kamu harus join VC dulu.', ephemeral: true });
        return;
      }
      const existing = getVoiceConnection(interaction.guildId);
      if (existing && existing.joinConfig.channelId === voiceChannel.id) {
        await interaction.reply({ content: `Bot sudah ada di VC **${voiceChannel.name}** (AFK).`, ephemeral: true });
        return;
      }
      if (existing) existing.destroy();
      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guildId,
        adapterCreator: interaction.guild.voiceAdapterCreator,
        selfDeaf: false,
        selfMute: false,
      });
      connection.on(VoiceConnectionStatus.Disconnected, () => {
        try { connection.destroy(); } catch {}
      });
      await interaction.reply(`Bot sudah join VC **${voiceChannel.name}** dan diam (AFK).`);
    } else if (interaction.commandName === 'dc') {
      const connection = getVoiceConnection(interaction.guildId);
      if (!connection) {
        await interaction.reply({ content: 'Bot lagi tidak ada di VC.', ephemeral: true });
        return;
      }
      connection.destroy();
      await interaction.reply('Bot sudah disconnect dari VC.');
    }
  } catch (err) {
    console.error('Error interaction:', err);
    if (!interaction.replied) {
      await interaction.reply({ content: 'Terjadi error.', ephemeral: true }).catch(() => {});
    }
  }
});

client.login(TOKEN);
